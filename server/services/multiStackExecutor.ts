import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import Redis from 'ioredis';
import { MongoClient } from 'mongodb';
import { config } from '../config.ts';
import { recordAuditEvent } from '../db/auditDb.ts';
import {
  validateReadOnlyElasticsearchRequest,
  validateReadOnlyGraphql,
  validateReadOnlyMongoQuery,
  validateReadOnlyRedisCommand,
} from '../lib/connectorGuards.ts';
import { runtimeMetrics } from '../lib/prometheusMetrics.ts';
import { validateReadOnlySql } from '../lib/readOnlySqlGuard.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import type { DataSourceRecord, DataSourceTableSchema } from '../types.ts';
import { buildPrometheusExposition } from './metricsService.ts';
import type { DataActorContext } from './dataSourceExecutor.ts';

export interface MultiStackExecutionOutput {
  status: 'ok' | 'blocked_write' | 'error';
  engine: string;
  queryPreview: string;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  data?: unknown;
  durationMs: number;
  error?: string;
}

function logBlockedAttempt(params: {
  source: DataSourceRecord;
  actor?: DataActorContext;
  durationMs: number;
  blockedToken?: string;
  preview: string;
}) {
  runtimeMetrics.recordDataSourceQuery(
    params.source.name,
    params.source.kind,
    'rejected_write',
    params.durationMs
  );
  recordAuditEvent({
    requestId: params.actor?.requestId,
    category: 'datasource',
    action: 'datasource.query.blocked_write',
    severity: 'warn',
    outcome: 'blocked',
    actorId: params.actor?.userId ?? null,
    actorEmail: params.actor?.email ?? null,
    actorRole: params.actor?.role ?? null,
    tenantId: params.actor?.tenantId ?? null,
    resourceType: 'data_source',
    resourceId: params.source.id,
    durationMs: params.durationMs,
    summary: `Blocked non-read-only ${params.source.kind} operation on "${params.source.name}": ${params.blockedToken || 'mutation'}`,
    metadata: {
      sourceName: params.source.name,
      kind: params.source.kind,
      blockedToken: params.blockedToken || null,
      attemptedPreview: params.preview.slice(0, 240),
    },
  });
}

function logExecutedQuery(params: {
  source: DataSourceRecord;
  actor?: DataActorContext;
  durationMs: number;
  rowCount: number;
  preview: string;
}) {
  runtimeMetrics.recordDataSourceQuery(
    params.source.name,
    params.source.kind,
    'ok',
    params.durationMs
  );
  recordAuditEvent({
    requestId: params.actor?.requestId,
    category: 'datasource',
    action: 'datasource.query.executed',
    severity: 'info',
    outcome: 'success',
    actorId: params.actor?.userId ?? null,
    actorEmail: params.actor?.email ?? null,
    actorRole: params.actor?.role ?? null,
    tenantId: params.actor?.tenantId ?? null,
    resourceType: 'data_source',
    resourceId: params.source.id,
    durationMs: params.durationMs,
    summary: `Read-only ${params.source.kind} query executed on "${params.source.name}" (${params.rowCount} items, ${params.durationMs}ms)`,
    metadata: {
      sourceName: params.source.name,
      kind: params.source.kind,
      rowCount: params.rowCount,
      queryPreview: params.preview.slice(0, 240),
    },
  });
}

/**
 * ClickHouse HTTP interface strictly enforced with `readonly=1` + static SQL read-only guardrail.
 */
export async function executeReadOnlyClickHouse(params: {
  source: DataSourceRecord;
  rawSql: string;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const check = validateReadOnlySql(params.rawSql, 200);
  if (!check.allowed) {
    const durationMs = Date.now() - started;
    logBlockedAttempt({
      source: params.source,
      actor: params.actor,
      durationMs,
      blockedToken: check.blockedKeyword,
      preview: params.rawSql,
    });
    return {
      status: 'blocked_write',
      engine: 'clickhouse',
      queryPreview: params.rawSql,
      rows: [],
      rowCount: 0,
      durationMs,
      error: check.reason || 'Write operations are blocked on ClickHouse.',
    };
  }

  try {
    const safeUrl = validateSafeExternalUrl(params.source.connectionUri, { requireHttps: false });
    safeUrl.searchParams.set('readonly', '1');
    safeUrl.searchParams.set('max_execution_time', '8');

    const headers: Record<string, string> = {
      'Content-Type': 'text/plain; charset=utf-8',
      Accept: 'application/json',
    };
    if (params.source.authHeaderName && params.source.authHeaderValue) {
      headers[params.source.authHeaderName] = params.source.authHeaderValue;
    }

    const sqlWithFormat = /\bFORMAT\s+\w+\s*$/i.test(check.sanitizedSql)
      ? check.sanitizedSql
      : `${check.sanitizedSql} FORMAT JSON`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch(safeUrl.toString(), {
        method: 'POST',
        headers,
        body: sqlWithFormat,
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`ClickHouse HTTP ${resp.status}: ${text.slice(0, 240)}`);
      }
      const parsed = JSON.parse(text) as { data?: Array<Record<string, unknown>> };
      const rows = Array.isArray(parsed.data) ? parsed.data.slice(0, 200) : [];
      const durationMs = Date.now() - started;
      logExecutedQuery({
        source: params.source,
        actor: params.actor,
        durationMs,
        rowCount: rows.length,
        preview: check.sanitizedSql,
      });
      return {
        status: 'ok',
        engine: 'clickhouse',
        queryPreview: check.sanitizedSql,
        rows,
        rowCount: rows.length,
        durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'clickhouse', 'error', durationMs);
    return {
      status: 'error',
      engine: 'clickhouse',
      queryPreview: check.sanitizedSql,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'ClickHouse query failed.',
    };
  }
}

/**
 * Native MongoDB Read-Only executor (find / count / safe aggregate only).
 */
export async function executeReadOnlyMongo(params: {
  source: DataSourceRecord;
  payload: {
    collection: string;
    operation?: string;
    filter?: Record<string, unknown>;
    pipeline?: Array<Record<string, unknown>>;
    limit?: number;
  };
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const guard = validateReadOnlyMongoQuery(params.payload);
  const preview = `${params.payload.collection}.${params.payload.operation || 'find'}`;

  if (!guard.allowed) {
    const durationMs = Date.now() - started;
    logBlockedAttempt({
      source: params.source,
      actor: params.actor,
      durationMs,
      blockedToken: guard.blockedToken,
      preview,
    });
    return {
      status: 'blocked_write',
      engine: 'mongodb',
      queryPreview: preview,
      rows: [],
      rowCount: 0,
      durationMs,
      error: guard.reason,
    };
  }

  const client = new MongoClient(params.source.connectionUri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 8000,
  });

  try {
    await client.connect();
    const db = client.db();
    const col = db.collection(guard.collection);
    let rows: Array<Record<string, unknown>> = [];

    if (guard.operation === 'count') {
      const filter =
        params.payload.filter && typeof params.payload.filter === 'object'
          ? params.payload.filter
          : {};
      const count = await col.countDocuments(filter, { maxTimeMS: 8000 });
      rows = [{ collection: guard.collection, count }];
    } else if (guard.operation === 'aggregate') {
      const pipeline = Array.isArray(params.payload.pipeline) ? params.payload.pipeline : [];
      const docs = await col
        .aggregate([...pipeline, { $limit: guard.limit }], { maxTimeMS: 8000 })
        .toArray();
      rows = docs.map((d) => ({ ...d, _id: String(d._id ?? '') }));
    } else {
      const filter =
        params.payload.filter && typeof params.payload.filter === 'object'
          ? params.payload.filter
          : {};
      const docs = await col.find(filter).limit(guard.limit).maxTimeMS(8000).toArray();
      rows = docs.map((d) => ({ ...d, _id: String(d._id ?? '') }));
    }

    const durationMs = Date.now() - started;
    logExecutedQuery({
      source: params.source,
      actor: params.actor,
      durationMs,
      rowCount: rows.length,
      preview,
    });
    return {
      status: 'ok',
      engine: 'mongodb',
      queryPreview: preview,
      rows,
      rowCount: rows.length,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'mongodb', 'error', durationMs);
    return {
      status: 'error',
      engine: 'mongodb',
      queryPreview: preview,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'MongoDB read-only query failed.',
    };
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Native Redis / Valkey strict read-only command executor.
 */
export async function executeReadOnlyRedis(params: {
  source: DataSourceRecord;
  rawCommand: string;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const guard = validateReadOnlyRedisCommand(params.rawCommand);

  if (!guard.allowed) {
    const durationMs = Date.now() - started;
    logBlockedAttempt({
      source: params.source,
      actor: params.actor,
      durationMs,
      blockedToken: guard.blockedToken,
      preview: params.rawCommand,
    });
    return {
      status: 'blocked_write',
      engine: 'redis',
      queryPreview: params.rawCommand,
      rows: [],
      rowCount: 0,
      durationMs,
      error: guard.reason,
    };
  }

  const redis = new Redis(params.source.connectionUri, {
    connectTimeout: 5000,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });

  try {
    await redis.connect();
    const rawResult = await redis.call(guard.command, ...guard.args);
    const rows = Array.isArray(rawResult)
      ? rawResult.slice(0, 200).map((val, idx) => ({ index: idx, value: val }))
      : [{ command: guard.command, result: rawResult }];
    const durationMs = Date.now() - started;
    logExecutedQuery({
      source: params.source,
      actor: params.actor,
      durationMs,
      rowCount: rows.length,
      preview: `${guard.command} ${guard.args.join(' ')}`.trim(),
    });
    return {
      status: 'ok',
      engine: 'redis',
      queryPreview: `${guard.command} ${guard.args.join(' ')}`.trim(),
      rows,
      rowCount: rows.length,
      data: rawResult,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'redis', 'error', durationMs);
    return {
      status: 'error',
      engine: 'redis',
      queryPreview: params.rawCommand,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'Redis read-only command failed.',
    };
  } finally {
    redis.disconnect();
  }
}

/**
 * Read-Only Elasticsearch / OpenSearch search & index inspection executor.
 */
export async function executeReadOnlyElasticsearch(params: {
  source: DataSourceRecord;
  endpointPath: string;
  body?: Record<string, unknown>;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const guard = validateReadOnlyElasticsearchRequest(params.endpointPath, params.body);

  if (!guard.allowed) {
    const durationMs = Date.now() - started;
    logBlockedAttempt({
      source: params.source,
      actor: params.actor,
      durationMs,
      blockedToken: guard.blockedToken,
      preview: params.endpointPath,
    });
    return {
      status: 'blocked_write',
      engine: 'elasticsearch',
      queryPreview: params.endpointPath,
      rows: [],
      rowCount: 0,
      durationMs,
      error: guard.reason,
    };
  }

  try {
    const base = params.source.connectionUri.replace(/\/+$/, '');
    const safeUrl = validateSafeExternalUrl(`${base}${guard.normalizedPath}`, {
      requireHttps: false,
    });
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(params.body ? { 'Content-Type': 'application/json' } : {}),
    };
    if (params.source.authHeaderName && params.source.authHeaderValue) {
      headers[params.source.authHeaderName] = params.source.authHeaderValue;
    }

    const usePost = Boolean(params.body && guard.normalizedPath.includes('_search'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch(safeUrl.toString(), {
        method: usePost ? 'POST' : 'GET',
        headers,
        body: usePost ? JSON.stringify(params.body) : undefined,
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`Elasticsearch HTTP ${resp.status}: ${text.slice(0, 240)}`);
      }
      const parsed = JSON.parse(text) as Record<string, unknown>;
      let rows: Array<Record<string, unknown>> = [];
      const hitsObj = parsed.hits as { hits?: Array<Record<string, unknown>> } | undefined;
      if (Array.isArray(hitsObj?.hits)) {
        rows = hitsObj.hits.slice(0, 100).map((h) => ({
          _index: h._index,
          _id: h._id,
          _score: h._score,
          ...((h._source as Record<string, unknown>) || {}),
        }));
      } else if (Array.isArray(parsed)) {
        rows = (parsed as Array<Record<string, unknown>>).slice(0, 100);
      } else {
        rows = [parsed];
      }
      const durationMs = Date.now() - started;
      logExecutedQuery({
        source: params.source,
        actor: params.actor,
        durationMs,
        rowCount: rows.length,
        preview: guard.normalizedPath,
      });
      return {
        status: 'ok',
        engine: 'elasticsearch',
        queryPreview: guard.normalizedPath,
        rows,
        rowCount: rows.length,
        data: parsed,
        durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'elasticsearch', 'error', durationMs);
    return {
      status: 'error',
      engine: 'elasticsearch',
      queryPreview: guard.normalizedPath,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'Elasticsearch read-only query failed.',
    };
  }
}

/**
 * Read-Only GraphQL query executor (blocks all mutations & subscriptions).
 */
export async function executeReadOnlyGraphql(params: {
  source: DataSourceRecord;
  query: string;
  variables?: Record<string, unknown>;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const guard = validateReadOnlyGraphql(params.query);

  if (!guard.allowed) {
    const durationMs = Date.now() - started;
    logBlockedAttempt({
      source: params.source,
      actor: params.actor,
      durationMs,
      blockedToken: guard.blockedToken,
      preview: params.query,
    });
    return {
      status: 'blocked_write',
      engine: 'graphql',
      queryPreview: params.query,
      rows: [],
      rowCount: 0,
      durationMs,
      error: guard.reason,
    };
  }

  try {
    const safeUrl = validateSafeExternalUrl(params.source.connectionUri, { requireHttps: false });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (params.source.authHeaderName && params.source.authHeaderValue) {
      headers[params.source.authHeaderName] = params.source.authHeaderValue;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch(safeUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: params.query,
          ...(params.variables ? { variables: params.variables } : {}),
        }),
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`GraphQL HTTP ${resp.status}: ${text.slice(0, 240)}`);
      }
      const parsed = JSON.parse(text) as { data?: Record<string, unknown>; errors?: unknown[] };
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0 && !parsed.data) {
        throw new Error(JSON.stringify(parsed.errors[0]).slice(0, 240));
      }
      const dataObj = parsed.data || {};
      const firstArrayKey = Object.keys(dataObj).find((k) => Array.isArray(dataObj[k]));
      const rows = firstArrayKey
        ? ((dataObj[firstArrayKey] as Array<Record<string, unknown>>) || []).slice(0, 150)
        : [dataObj];
      const durationMs = Date.now() - started;
      logExecutedQuery({
        source: params.source,
        actor: params.actor,
        durationMs,
        rowCount: rows.length,
        preview: params.query,
      });
      return {
        status: 'ok',
        engine: 'graphql',
        queryPreview: params.query,
        rows,
        rowCount: rows.length,
        data: parsed.data,
        durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'graphql', 'error', durationMs);
    return {
      status: 'error',
      engine: 'graphql',
      queryPreview: params.query,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'GraphQL read-only query failed.',
    };
  }
}

/**
 * Parses Prometheus text exposition lines matching a metric name / selector for `internal://arahint-prometheus`.
 */
function queryInternalArahintPrometheus(promql: string): Array<Record<string, unknown>> {
  const { prometheusText: raw } = buildPrometheusExposition();
  const unwrapped = promql.trim().replace(/^[a-z_]+\(\s*([^)]+?)\s*\)$/i, '$1');
  const filter = unwrapped.replace(/\{.*\}$/, '').trim().toLowerCase();
  const rows: Array<Record<string, unknown>> = [];

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})?\s+([0-9eE.+_-]+)$/.exec(trimmed);
    if (!match) continue;
    const metric = match[1];
    const labels = match[2] || '{}';
    const value = Number(match[3]);
    if (!filter || metric.toLowerCase().includes(filter)) {
      rows.push({ metric, labels, value });
    }
    if (rows.length >= 120) break;
  }
  return rows;
}

/**
 * Read-Only Prometheus / VictoriaMetrics PromQL instant query executor.
 */
export async function executeReadOnlyPrometheus(params: {
  source: DataSourceRecord;
  promql: string;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const query = String(params.promql || 'arahint_http_requests_total').trim();

  if (params.source.connectionUri === 'internal://arahint-prometheus') {
    const rows = queryInternalArahintPrometheus(query);
    const durationMs = Date.now() - started;
    logExecutedQuery({
      source: params.source,
      actor: params.actor,
      durationMs,
      rowCount: rows.length,
      preview: query,
    });
    return {
      status: 'ok',
      engine: 'prometheus',
      queryPreview: query,
      rows,
      rowCount: rows.length,
      data: { status: 'success', data: { resultType: 'vector', result: rows } },
      durationMs,
    };
  }

  try {
    const base = params.source.connectionUri.replace(/\/+$/, '');
    const safeUrl = validateSafeExternalUrl(`${base}/api/v1/query`, { requireHttps: false });
    safeUrl.searchParams.set('query', query);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (params.source.authHeaderName && params.source.authHeaderValue) {
      headers[params.source.authHeaderName] = params.source.authHeaderValue;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(safeUrl.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`Prometheus HTTP ${resp.status}: ${text.slice(0, 240)}`);
      }
      const parsed = JSON.parse(text) as {
        data?: { result?: Array<{ metric: Record<string, string>; value?: [number, string] }> };
      };
      const series = Array.isArray(parsed.data?.result) ? parsed.data!.result! : [];
      const rows = series.slice(0, 120).map((s) => ({
        metric: s.metric.__name__ || query,
        labels: JSON.stringify(s.metric),
        value: s.value ? Number(s.value[1]) : null,
      }));
      const durationMs = Date.now() - started;
      logExecutedQuery({
        source: params.source,
        actor: params.actor,
        durationMs,
        rowCount: rows.length,
        preview: query,
      });
      return {
        status: 'ok',
        engine: 'prometheus',
        queryPreview: query,
        rows,
        rowCount: rows.length,
        data: parsed,
        durationMs,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 'prometheus', 'error', durationMs);
    return {
      status: 'error',
      engine: 'prometheus',
      queryPreview: query,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'Prometheus PromQL query failed.',
    };
  }
}

/**
 * Read-Only AWS S3 / MinIO / Cloudflare R2 Object Data Lake inspector.
 * Supports listing objects under a prefix or previewing a single JSON/CSV/text object (strictly read-only).
 */
export async function executeReadOnlyS3DataLake(params: {
  source: DataSourceRecord;
  prefixOrKey?: string;
  actor?: DataActorContext;
}): Promise<MultiStackExecutionOutput> {
  const started = Date.now();
  const rawUri = params.source.connectionUri.trim();
  const s3Match = /^s3:\/\/([^/]+)(?:\/(.*))?$/i.exec(rawUri);
  const bucket = s3Match?.[1] || config.s3.bucket;
  const basePrefix = (s3Match?.[2] || '').replace(/^\/+/, '');
  const reqTarget = String(params.prefixOrKey || '').replace(/^\/+/, '');

  if (!bucket || !config.s3.accessKeyId || !config.s3.secretAccessKey) {
    return {
      status: 'error',
      engine: 's3_datalake',
      queryPreview: reqTarget || basePrefix || rawUri,
      rows: [],
      rowCount: 0,
      durationMs: Date.now() - started,
      error:
        'S3 / MinIO credentials are not configured in host environment (S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY).',
    };
  }

  const client = new S3Client({
    region: config.s3.region,
    endpoint: config.s3.endpoint || undefined,
    forcePathStyle: config.s3.forcePathStyle,
    credentials: {
      accessKeyId: config.s3.accessKeyId,
      secretAccessKey: config.s3.secretAccessKey,
    },
  });

  try {
    const effectiveKey = reqTarget || basePrefix;
    const isFileKey = Boolean(effectiveKey && /\.(json|jsonl|ndjson|csv|txt|tsv)$/i.test(effectiveKey));

    if (isFileKey) {
      const obj = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: effectiveKey, Range: 'bytes=0-65535' })
      );
      const bodyStr = (await obj.Body?.transformToString('utf-8')) || '';
      let rows: Array<Record<string, unknown>> = [{ key: effectiveKey, preview: bodyStr.slice(0, 4000) }];
      if (effectiveKey.endsWith('.json')) {
        try {
          const parsed = JSON.parse(bodyStr);
          if (Array.isArray(parsed)) rows = parsed.slice(0, 100) as Array<Record<string, unknown>>;
          else if (parsed && typeof parsed === 'object') rows = [parsed as Record<string, unknown>];
        } catch {
          // Keep preview row
        }
      }
      const durationMs = Date.now() - started;
      logExecutedQuery({
        source: params.source,
        actor: params.actor,
        durationMs,
        rowCount: rows.length,
        preview: `s3://${bucket}/${effectiveKey}`,
      });
      return {
        status: 'ok',
        engine: 's3_datalake',
        queryPreview: `s3://${bucket}/${effectiveKey}`,
        rows,
        rowCount: rows.length,
        durationMs,
      };
    }

    const listed = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: effectiveKey || undefined,
        MaxKeys: 50,
      })
    );
    const rows = (listed.Contents || []).map((item) => ({
      key: item.Key || '',
      size_bytes: Number(item.Size || 0),
      last_modified: item.LastModified ? item.LastModified.toISOString() : '',
    }));
    const durationMs = Date.now() - started;
    logExecutedQuery({
      source: params.source,
      actor: params.actor,
      durationMs,
      rowCount: rows.length,
      preview: `LIST s3://${bucket}/${effectiveKey}`,
    });
    return {
      status: 'ok',
      engine: 's3_datalake',
      queryPreview: `LIST s3://${bucket}/${effectiveKey}`,
      rows,
      rowCount: rows.length,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - started;
    runtimeMetrics.recordDataSourceQuery(params.source.name, 's3_datalake', 'error', durationMs);
    return {
      status: 'error',
      engine: 's3_datalake',
      queryPreview: `s3://${bucket}/${reqTarget || basePrefix}`,
      rows: [],
      rowCount: 0,
      durationMs,
      error: err instanceof Error ? err.message : 'S3 Data Lake read failed.',
    };
  }
}

/**
 * Introspects live schemas/collections/indices/metrics for all extended connector engines.
 */
export async function introspectExtendedDataSource(
  source: DataSourceRecord,
  actor?: DataActorContext
): Promise<{ ok: boolean; tables: DataSourceTableSchema[]; message: string }> {
  if (source.kind === 'clickhouse') {
    const res = await executeReadOnlyClickHouse({
      source,
      rawSql: 'SELECT table, name FROM system.columns WHERE database = currentDatabase() LIMIT 200',
      actor,
    });
    if (res.status !== 'ok') return { ok: false, tables: [], message: res.error || 'ClickHouse failed.' };
    const map = new Map<string, string[]>();
    for (const r of res.rows) {
      const t = String(r.table || '');
      const c = String(r.name || '');
      if (!t) continue;
      const list = map.get(t) || [];
      list.push(c);
      map.set(t, list);
    }
    const tables = Array.from(map.entries()).map(([name, columns]) => ({ name, columns }));
    return { ok: true, tables, message: `Connected to ClickHouse (readonly=1). Discovered ${tables.length} tables.` };
  }

  if (source.kind === 'mongodb') {
    const client = new MongoClient(source.connectionUri, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
    });
    try {
      await client.connect();
      const cols = await client.db().listCollections().toArray();
      const tables: DataSourceTableSchema[] = cols
        .filter((c) => !c.name.startsWith('system.'))
        .slice(0, 40)
        .map((c) => ({ name: c.name, columns: ['_id', '(document fields)'] }));
      return {
        ok: true,
        tables,
        message: `Connected to MongoDB (Read-Only). Discovered ${tables.length} collections.`,
      };
    } catch (err) {
      return {
        ok: false,
        tables: [],
        message: err instanceof Error ? err.message : 'MongoDB connection failed.',
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  if (source.kind === 'redis') {
    const res = await executeReadOnlyRedis({ source, rawCommand: 'PING', actor });
    return {
      ok: res.status === 'ok',
      tables: [],
      message: res.status === 'ok' ? 'Connected to Redis / Valkey (Read-Only allowlist active).' : res.error || 'Redis connection failed.',
    };
  }

  if (source.kind === 'elasticsearch') {
    const res = await executeReadOnlyElasticsearch({
      source,
      endpointPath: '/_cat/indices?format=json',
      actor,
    });
    const tables: DataSourceTableSchema[] =
      res.status === 'ok'
        ? res.rows.slice(0, 30).map((r) => ({
            name: String(r.index || 'index'),
            columns: ['_id', '_source'],
            rowCountEstimate: Number(r['docs.count'] || 0) || undefined,
          }))
        : [];
    return {
      ok: res.status === 'ok',
      tables,
      message:
        res.status === 'ok'
          ? `Connected to Elasticsearch (Read-Only). Found ${tables.length} indices.`
          : res.error || 'Elasticsearch connection failed.',
    };
  }

  if (source.kind === 'graphql') {
    const res = await executeReadOnlyGraphql({
      source,
      query: 'query { __schema { queryType { name } } }',
      actor,
    });
    return {
      ok: res.status === 'ok',
      tables: [],
      message:
        res.status === 'ok'
          ? 'Connected to GraphQL endpoint (strict Query-Only mode).'
          : res.error || 'GraphQL introspection failed.',
    };
  }

  if (source.kind === 'prometheus') {
    const res = await executeReadOnlyPrometheus({
      source,
      promql: 'arahint_http_requests_total',
      actor,
    });
    return {
      ok: res.status === 'ok',
      tables: [],
      message:
        res.status === 'ok'
          ? `Connected to Prometheus PromQL (${res.rowCount} live series retrieved).`
          : res.error || 'Prometheus connection failed.',
    };
  }

  if (source.kind === 's3_datalake') {
    const res = await executeReadOnlyS3DataLake({ source, actor });
    return {
      ok: res.status === 'ok',
      tables: [],
      message:
        res.status === 'ok'
          ? `Connected to S3 Data Lake (Read-Only). Listed ${res.rowCount} objects.`
          : res.error || 'S3 Data Lake connection failed.',
    };
  }

  return { ok: false, tables: [], message: `Unsupported connector kind: ${source.kind}` };
}
