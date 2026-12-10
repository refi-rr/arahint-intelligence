import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { config } from '../config.ts';
import { recordAuditEvent } from '../db/auditDb.ts';
import { updateDataSourceRecord } from '../db/dataSourcesDb.ts';
import { runtimeMetrics } from '../lib/prometheusMetrics.ts';
import { resolveSafeSqlitePath, validateReadOnlySql } from '../lib/readOnlySqlGuard.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import type { DataSourceRecord, DataSourceTableSchema } from '../types.ts';
import {
  executeReadOnlyClickHouse,
  introspectExtendedDataSource,
} from './multiStackExecutor.ts';

export interface DataActorContext {
  userId?: string | null;
  email?: string | null;
  role?: string | null;
  tenantId?: string | null;
  requestId?: string;
}

export interface SqlExecutionOutput {
  status: 'ok' | 'blocked_write' | 'error';
  executedSql: string;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  durationMs: number;
  error?: string;
}

export interface ApiExecutionOutput {
  status: 'ok' | 'error';
  url: string;
  httpStatus: number;
  data: unknown;
  durationMs: number;
  error?: string;
}

function resolveConfinementPath(rawUri: string): string {
  const check = resolveSafeSqlitePath({
    rawPath: rawUri,
    allowedBaseDirs: config.allowedSqliteDirs,
    forbiddenFilePaths: [config.dbPath],
  });
  if (!check.ok || !check.resolvedPath) {
    throw new Error(check.error || 'SQLite path is not permitted.');
  }
  return check.resolvedPath;
}

/**
 * Executes a strictly READ-ONLY SQL query against a connected SQLite, PostgreSQL, or MySQL database.
 * Enforces both static AST/keyword read-only guardrails AND engine-level read-only transactions.
 */
export async function executeReadOnlySqlOnSource(params: {
  source: DataSourceRecord;
  rawSql: string;
  maxRows?: number;
  actor?: DataActorContext;
}): Promise<SqlExecutionOutput> {
  const started = Date.now();
  const { source, rawSql, actor } = params;

  if (source.kind === 'clickhouse') {
    const ch = await executeReadOnlyClickHouse({ source, rawSql, actor });
    return {
      status: ch.status,
      executedSql: ch.queryPreview,
      rows: ch.rows,
      rowCount: ch.rowCount,
      durationMs: ch.durationMs,
      error: ch.error,
    };
  }

  if (source.kind !== 'sqlite' && source.kind !== 'postgres' && source.kind !== 'mysql') {
    return {
      status: 'error',
      executedSql: rawSql,
      rows: [],
      rowCount: 0,
      durationMs: Date.now() - started,
      error: `"${source.name}" (${source.kind}) is not a SQL database connector.`,
    };
  }

  // Layer 1: Static Read-Only SQL Guardrail
  const check = validateReadOnlySql(rawSql, params.maxRows ?? 200);
  if (!check.allowed) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(source.name, source.kind, 'rejected_write', durationMs);
    recordAuditEvent({
      requestId: actor?.requestId,
      category: 'datasource',
      action: 'datasource.query.blocked_write',
      severity: 'warn',
      outcome: 'blocked',
      actorId: actor?.userId ?? null,
      actorEmail: actor?.email ?? null,
      actorRole: actor?.role ?? null,
      tenantId: actor?.tenantId ?? null,
      resourceType: 'data_source',
      resourceId: source.id,
      durationMs,
      summary: `Blocked non-read-only SQL on "${source.name}": ${check.blockedKeyword || 'mutation'}`,
      metadata: {
        sourceName: source.name,
        kind: source.kind,
        blockedKeyword: check.blockedKeyword || null,
        attemptedSqlPreview: rawSql.slice(0, 240),
      },
    });
    return {
      status: 'blocked_write',
      executedSql: rawSql,
      rows: [],
      rowCount: 0,
      durationMs,
      error: check.reason || 'Write operations are strictly forbidden in read-only mode.',
    };
  }

  const sql = check.sanitizedSql;

  try {
    let rows: Array<Record<string, unknown>> = [];

    if (source.kind === 'sqlite') {
      const safePath = resolveConfinementPath(source.connectionUri);
      // Layer 2: OS/SQLite-level readOnly file descriptor
      const roDb = new DatabaseSync(safePath, { readOnly: true });
      try {
        const result = roDb.prepare(sql).all() as Array<Record<string, unknown>>;
        rows = result.slice(0, 200);
      } finally {
        roDb.close();
      }
    } else if (source.kind === 'postgres') {
      // Layer 2: PostgreSQL READ ONLY transaction + statement timeout + forced ROLLBACK
      const client = new pg.Client({
        connectionString: source.connectionUri,
        connectionTimeoutMillis: 6000,
        query_timeout: 8000,
      });
      await client.connect();
      try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query("SET LOCAL statement_timeout = '8000ms'");
        const res = await client.query(sql);
        rows = (res.rows as Array<Record<string, unknown>>).slice(0, 200);
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        await client.end().catch(() => {});
      }
    } else if (source.kind === 'mysql') {
      // Layer 2: MySQL READ ONLY transaction + forced ROLLBACK
      const conn = await mysql.createConnection({
        uri: source.connectionUri,
        connectTimeout: 6000,
        multipleStatements: false,
      });
      try {
        await conn.query('SET SESSION TRANSACTION READ ONLY');
        await conn.query('START TRANSACTION READ ONLY');
        const [rawRows] = await conn.query({ sql, timeout: 8000 });
        rows = Array.isArray(rawRows)
          ? (rawRows as Array<Record<string, unknown>>).slice(0, 200)
          : [];
      } finally {
        await conn.query('ROLLBACK').catch(() => {});
        await conn.end().catch(() => {});
      }
    }

    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(source.name, source.kind, 'ok', durationMs);
    recordAuditEvent({
      requestId: actor?.requestId,
      category: 'datasource',
      action: 'datasource.query.executed',
      severity: 'info',
      outcome: 'success',
      actorId: actor?.userId ?? null,
      actorEmail: actor?.email ?? null,
      actorRole: actor?.role ?? null,
      tenantId: actor?.tenantId ?? null,
      resourceType: 'data_source',
      resourceId: source.id,
      durationMs,
      summary: `Read-only SQL executed on "${source.name}" (${rows.length} rows, ${durationMs}ms)`,
      metadata: {
        sourceName: source.name,
        kind: source.kind,
        rowCount: rows.length,
        sqlPreview: sql.slice(0, 300),
      },
    });

    return {
      status: 'ok',
      executedSql: sql,
      rows,
      rowCount: rows.length,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    const message = err instanceof Error ? err.message : 'Database query failed.';
    runtimeMetrics.recordDataSourceQuery(source.name, source.kind, 'error', durationMs);
    recordAuditEvent({
      requestId: actor?.requestId,
      category: 'datasource',
      action: 'datasource.query.error',
      severity: 'error',
      outcome: 'error',
      actorId: actor?.userId ?? null,
      actorEmail: actor?.email ?? null,
      actorRole: actor?.role ?? null,
      tenantId: actor?.tenantId ?? null,
      resourceType: 'data_source',
      resourceId: source.id,
      durationMs,
      summary: `Read-only SQL failed on "${source.name}": ${message.slice(0, 140)}`,
      metadata: {
        sourceName: source.name,
        kind: source.kind,
        error: message.slice(0, 260),
      },
    });

    return {
      status: 'error',
      executedSql: sql,
      rows: [],
      rowCount: 0,
      durationMs,
      error: message,
    };
  }
}

/**
 * Built-in read-only sample commerce REST API responder (`internal://demo-erp`)
 * powered directly from the read-only sample analytics SQLite database so multi-source
 * DB + API demonstrations work reliably on isolated host networks.
 */
function executeInternalDemoErpApi(endpointPath: string, queryParams: Record<string, string>): unknown {
  const sampleDbPath = path.resolve(config.dataDir, 'sample_business_analytics.sqlite');
  const roDb = new DatabaseSync(sampleDbPath, { readOnly: true });
  try {
    const cleanEp = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    if (cleanEp === '/channel-breakdown') {
      const rows = roDb
        .prepare(
          `SELECT channel, COUNT(*) AS orders, COALESCE(SUM(net_revenue_idr), 0) AS net_revenue_idr
           FROM sales_orders
           WHERE status != 'cancelled' AND date(order_date) >= date('now', '-6 days')
           GROUP BY channel ORDER BY net_revenue_idr DESC`
        )
        .all();
      return {
        endpoint: cleanEp,
        period: queryParams.period || 'this_week',
        channels: rows,
      };
    }

    if (cleanEp === '/receivables-health') {
      const rows = roDb
        .prepare(
          `SELECT payment_status, COUNT(*) AS invoice_count, COALESCE(SUM(amount_idr), 0) AS total_idr
           FROM invoices GROUP BY payment_status`
        )
        .all();
      return {
        endpoint: cleanEp,
        receivables: rows,
      };
    }

    // Default: /revenue-summary
    const thisWeek = roDb
      .prepare(
        `SELECT COUNT(*) AS orders, COALESCE(SUM(net_revenue_idr), 0) AS net_revenue_idr
         FROM sales_orders WHERE status != 'cancelled' AND date(order_date) >= date('now', '-6 days')`
      )
      .get() as { orders: number; net_revenue_idr: number };

    const lastWeek = roDb
      .prepare(
        `SELECT COUNT(*) AS orders, COALESCE(SUM(net_revenue_idr), 0) AS net_revenue_idr
         FROM sales_orders WHERE status != 'cancelled' AND date(order_date) >= date('now', '-13 days') AND date(order_date) < date('now', '-6 days')`
      )
      .get() as { orders: number; net_revenue_idr: number };

    const wowGrowthPct =
      lastWeek.net_revenue_idr > 0
        ? Number((((thisWeek.net_revenue_idr - lastWeek.net_revenue_idr) / lastWeek.net_revenue_idr) * 100).toFixed(1))
        : 0;

    return {
      endpoint: cleanEp,
      period: queryParams.period || 'this_week',
      this_week_net_revenue_idr: Number(thisWeek.net_revenue_idr || 0),
      this_week_orders: Number(thisWeek.orders || 0),
      last_week_net_revenue_idr: Number(lastWeek.net_revenue_idr || 0),
      week_over_week_growth_pct: wowGrowthPct,
      currency: 'IDR',
      source: 'Commerce Operations ERP API (Read-Only)',
    };
  } finally {
    roDb.close();
  }
}

/**
 * Executes a strictly READ-ONLY HTTP GET call against a connected REST API data source
 * with SSRF validation and full audit logging.
 */
export async function executeReadOnlyApiOnSource(params: {
  source: DataSourceRecord;
  endpointPath: string;
  queryParams?: Record<string, string>;
  actor?: DataActorContext;
}): Promise<ApiExecutionOutput> {
  const started = Date.now();
  const { source, endpointPath, actor } = params;
  const queryParams = params.queryParams || {};

  if (source.kind !== 'rest_api') {
    return {
      status: 'error',
      url: endpointPath,
      httpStatus: 400,
      data: null,
      durationMs: Date.now() - started,
      error: `"${source.name}" is a SQL database, not a REST API connector.`,
    };
  }

  // Handle built-in sample read-only ERP API cleanly
  if (source.connectionUri === 'internal://demo-erp') {
    try {
      const data = executeInternalDemoErpApi(endpointPath, queryParams);
      const durationMs = Date.now() - started;
      runtimeMetrics.recordDataSourceQuery(source.name, 'rest_api', 'ok', durationMs);
      recordAuditEvent({
        requestId: actor?.requestId,
        category: 'datasource',
        action: 'datasource.api.executed',
        severity: 'info',
        outcome: 'success',
        actorId: actor?.userId ?? null,
        actorEmail: actor?.email ?? null,
        actorRole: actor?.role ?? null,
        tenantId: actor?.tenantId ?? null,
        resourceType: 'data_source',
        resourceId: source.id,
        durationMs,
        summary: `Read-only GET ${endpointPath} executed on "${source.name}" (${durationMs}ms)`,
        metadata: { sourceName: source.name, endpointPath, queryParams },
      });
      return {
        status: 'ok',
        url: `internal://demo-erp${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`,
        httpStatus: 200,
        data,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - started;
      return {
        status: 'error',
        url: endpointPath,
        httpStatus: 500,
        data: null,
        durationMs,
        error: err instanceof Error ? err.message : 'Internal demo ERP API error.',
      };
    }
  }

  try {
    const base = source.connectionUri.replace(/\/+$/, '');
    const ep = endpointPath ? (endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`) : '';
    const fullUrl = `${base}${ep}`;
    const safeUrl = validateSafeExternalUrl(fullUrl, { requireHttps: false });

    for (const [k, v] of Object.entries(queryParams)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        safeUrl.searchParams.set(k, String(v));
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'Arahint-DataConnector/1.0 (ReadOnly)',
    };
    if (source.authHeaderName && source.authHeaderValue) {
      headers[source.authHeaderName] = source.authHeaderValue;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(safeUrl.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const text = await resp.text();
      let parsed: unknown = text.slice(0, 8000);
      try {
        parsed = JSON.parse(text);
      } catch {
        // Keep text snippet
      }
      const durationMs = Date.now() - started;
      const ok = resp.ok;
      runtimeMetrics.recordDataSourceQuery(source.name, 'rest_api', ok ? 'ok' : 'error', durationMs);
      recordAuditEvent({
        requestId: actor?.requestId,
        category: 'datasource',
        action: ok ? 'datasource.api.executed' : 'datasource.api.error',
        severity: ok ? 'info' : 'warn',
        outcome: ok ? 'success' : 'error',
        actorId: actor?.userId ?? null,
        actorEmail: actor?.email ?? null,
        actorRole: actor?.role ?? null,
        tenantId: actor?.tenantId ?? null,
        resourceType: 'data_source',
        resourceId: source.id,
        durationMs,
        httpMethod: 'GET',
        httpStatus: resp.status,
        summary: `Read-only GET ${safeUrl.pathname} on "${source.name}" → HTTP ${resp.status}`,
        metadata: { sourceName: source.name, endpointPath: safeUrl.pathname },
      });

      return {
        status: ok ? 'ok' : 'error',
        url: safeUrl.toString(),
        httpStatus: resp.status,
        data: parsed,
        durationMs,
        ...(ok ? {} : { error: `External API returned HTTP ${resp.status}` }),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const durationMs = Date.now() - started;
    const msg = err instanceof Error ? err.message : 'REST API request failed.';
    runtimeMetrics.recordDataSourceQuery(source.name, 'rest_api', 'error', durationMs);
    return {
      status: 'error',
      url: endpointPath,
      httpStatus: 0,
      data: null,
      durationMs,
      error: msg,
    };
  }
}

/**
 * Tests connectivity and introspects live table/column schemas in strictly Read-Only mode.
 */
export async function testAndIntrospectDataSource(
  source: DataSourceRecord,
  actor?: DataActorContext
): Promise<{
  ok: boolean;
  tables: DataSourceTableSchema[];
  message: string;
  durationMs: number;
}> {
  const started = Date.now();
  try {
    if (source.kind === 'rest_api') {
      const ep = source.endpoints[0]?.path || '';
      const res = await executeReadOnlyApiOnSource({ source, endpointPath: ep, actor });
      const now = new Date().toISOString();
      updateDataSourceRecord(source.id, {
        lastTestedAt: now,
        lastStatus: res.status === 'ok' ? 'connected' : 'error',
        lastError: res.error || null,
      });
      return {
        ok: res.status === 'ok',
        tables: [],
        message:
          res.status === 'ok'
            ? `Connected to read-only REST API (HTTP ${res.httpStatus}) in ${res.durationMs}ms.`
            : res.error || 'REST API connection test failed.',
        durationMs: Date.now() - started,
      };
    }

    if (source.kind !== 'sqlite' && source.kind !== 'postgres' && source.kind !== 'mysql') {
      const ext = await introspectExtendedDataSource(source, actor);
      updateDataSourceRecord(source.id, {
        tables: ext.tables,
        lastTestedAt: new Date().toISOString(),
        lastStatus: ext.ok ? 'connected' : 'error',
        lastError: ext.ok ? null : ext.message,
      });
      return {
        ok: ext.ok,
        tables: ext.tables,
        message: ext.message,
        durationMs: Date.now() - started,
      };
    }

    const tables: DataSourceTableSchema[] = [];

    if (source.kind === 'sqlite') {
      const safePath = resolveConfinementPath(source.connectionUri);
      const roDb = new DatabaseSync(safePath, { readOnly: true });
      try {
        const tblRows = roDb
          .prepare(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name ASC LIMIT 40"
          )
          .all() as Array<{ name: string }>;

        for (const t of tblRows) {
          const safeName = t.name.replace(/"/g, '""');
          const cols = roDb.prepare(`PRAGMA table_info("${safeName}")`).all() as Array<{ name: string }>;
          const cnt = roDb.prepare(`SELECT COUNT(*) AS c FROM "${safeName}"`).get() as { c: number };
          tables.push({
            name: t.name,
            columns: cols.map((c) => c.name),
            rowCountEstimate: Number(cnt?.c || 0),
          });
        }
      } finally {
        roDb.close();
      }
    } else if (source.kind === 'postgres') {
      const client = new pg.Client({
        connectionString: source.connectionUri,
        connectionTimeoutMillis: 6000,
        query_timeout: 8000,
      });
      await client.connect();
      try {
        await client.query('BEGIN TRANSACTION READ ONLY');
        const res = await client.query<{ table_name: string; column_name: string }>(
          `SELECT table_name, column_name
           FROM information_schema.columns
           WHERE table_schema = 'public'
           ORDER BY table_name, ordinal_position
           LIMIT 400`
        );
        const map = new Map<string, string[]>();
        for (const r of res.rows) {
          const list = map.get(r.table_name) || [];
          list.push(r.column_name);
          map.set(r.table_name, list);
        }
        for (const [name, columns] of map.entries()) {
          tables.push({ name, columns });
        }
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        await client.end().catch(() => {});
      }
    } else if (source.kind === 'mysql') {
      const conn = await mysql.createConnection({
        uri: source.connectionUri,
        connectTimeout: 6000,
        multipleStatements: false,
      });
      try {
        await conn.query('SET SESSION TRANSACTION READ ONLY');
        await conn.query('START TRANSACTION READ ONLY');
        const [rawRows] = await conn.query(
          `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name
           FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
           ORDER BY TABLE_NAME, ORDINAL_POSITION
           LIMIT 400`
        );
        const map = new Map<string, string[]>();
        if (Array.isArray(rawRows)) {
          for (const r of rawRows as Array<{ table_name: string; column_name: string }>) {
            const list = map.get(r.table_name) || [];
            list.push(r.column_name);
            map.set(r.table_name, list);
          }
        }
        for (const [name, columns] of map.entries()) {
          tables.push({ name, columns });
        }
      } finally {
        await conn.query('ROLLBACK').catch(() => {});
        await conn.end().catch(() => {});
      }
    }

    const now = new Date().toISOString();
    updateDataSourceRecord(source.id, {
      tables,
      lastTestedAt: now,
      lastStatus: 'connected',
      lastError: null,
    });

    return {
      ok: true,
      tables,
      message: `Connected in strict Read-Only mode. Discovered ${tables.length} tables.`,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Connection failed.';
    updateDataSourceRecord(source.id, {
      lastTestedAt: new Date().toISOString(),
      lastStatus: 'error',
      lastError: msg,
    });
    return {
      ok: false,
      tables: [],
      message: msg,
      durationMs: Date.now() - started,
    };
  }
}
