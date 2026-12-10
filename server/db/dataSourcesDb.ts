import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';
import type {
  DataSourceEndpointDef,
  DataSourceKind,
  DataSourceRecord,
  DataSourceTableSchema,
  PublicDataSourceRecord,
} from '../types.ts';
import { getDb } from './database.ts';

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function maskConnectionUri(kind: DataSourceKind, uri: string): string {
  if (kind === 'sqlite') {
    return path.basename(uri) || uri;
  }
  if (uri.startsWith('internal://') || kind === 's3_datalake') {
    return uri;
  }
  try {
    const parsed = new URL(uri);
    if (parsed.password) {
      parsed.password = '****';
    }
    return parsed.toString();
  } catch {
    return uri.replace(/:([^:@/]+)@/, ':****@');
  }
}

export function toPublicDataSource(record: DataSourceRecord): PublicDataSourceRecord {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    description: record.description,
    tags: record.tags,
    readOnly: true,
    connectionDisplay: maskConnectionUri(record.kind, record.connectionUri),
    authHeaderName: record.authHeaderName,
    hasAuthSecret: Boolean(record.authHeaderValue),
    endpoints: record.endpoints,
    tables: record.tables,
    schemaSummary: record.schemaSummary,
    enabled: record.enabled,
    lastTestedAt: record.lastTestedAt,
    lastStatus: record.lastStatus,
    lastError: record.lastError,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapDataSourceRow(row: Record<string, unknown>): DataSourceRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    kind: String(row.kind) as DataSourceKind,
    description: String(row.description || ''),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    readOnly: true,
    connectionUri: String(row.connection_uri || ''),
    authHeaderName: String(row.auth_header_name || ''),
    authHeaderValue: String(row.auth_header_value || ''),
    endpoints: safeJsonParse<DataSourceEndpointDef[]>(row.endpoints_json, []),
    tables: safeJsonParse<DataSourceTableSchema[]>(row.tables_json, []),
    schemaSummary: String(row.schema_summary || ''),
    enabled: Boolean(row.enabled),
    lastTestedAt: row.last_tested_at ? String(row.last_tested_at) : null,
    lastStatus: (String(row.last_status || 'untested') as 'connected' | 'error' | 'untested'),
    lastError: row.last_error ? String(row.last_error) : null,
    createdBy: String(row.created_by || 'system'),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function isoDateDaysAgo(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Seeds an isolated, separate sample analytics SQLite database (`sample_business_analytics.sqlite`)
 * strictly outside the app auth DB so users can immediately test read-only SQL & LLM intent queries
 * like "ehh berapa revenue saya minggu ini?" out of the box.
 */
function ensureSampleAnalyticsDatabase(): string {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const sampleDbPath = path.resolve(config.dataDir, 'sample_business_analytics.sqlite');

  if (fs.existsSync(sampleDbPath)) {
    return sampleDbPath;
  }

  const sdb = new DatabaseSync(sampleDbPath);
  try {
    sdb.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        customer_id TEXT PRIMARY KEY,
        company_name TEXT NOT NULL,
        segment TEXT NOT NULL,
        city TEXT NOT NULL,
        account_owner TEXT NOT NULL,
        mrr_idr INTEGER NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sales_orders (
        order_id TEXT PRIMARY KEY,
        order_date TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        region TEXT NOT NULL,
        channel TEXT NOT NULL,
        product_category TEXT NOT NULL,
        gross_amount_idr INTEGER NOT NULL,
        discount_idr INTEGER NOT NULL,
        net_revenue_idr INTEGER NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoices (
        invoice_id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        due_date TEXT NOT NULL,
        paid_date TEXT,
        amount_idr INTEGER NOT NULL,
        payment_status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS support_tickets (
        ticket_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        priority TEXT NOT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL,
        resolution_minutes INTEGER NOT NULL
      );
    `);

    const insertCust = sdb.prepare(
      'INSERT INTO customers (customer_id, company_name, segment, city, account_owner, mrr_idr, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const customersData = [
      ['CUST-001', 'PT Nusantara FinTech', 'Enterprise', 'Jakarta', 'Nadia Putri', 48_000_000, 'active'],
      ['CUST-002', 'CV Sinar Logistik', 'Mid-Market', 'Surabaya', 'Dimas Pratama', 22_500_000, 'active'],
      ['CUST-003', 'PT Medika Digital', 'Enterprise', 'Bandung', 'Nadia Putri', 39_000_000, 'active'],
      ['CUST-004', 'Karya Retail Group', 'Mid-Market', 'Medan', 'Raka Mahendra', 18_000_000, 'active'],
      ['CUST-005', 'PT Energi Hijau ID', 'Enterprise', 'Jakarta', 'Nadia Putri', 62_000_000, 'active'],
      ['CUST-006', 'Studio Kreatif Bali', 'SMB', 'Denpasar', 'Raka Mahendra', 8_500_000, 'active'],
    ];
    for (const row of customersData) insertCust.run(...row);

    const insertOrder = sdb.prepare(
      'INSERT INTO sales_orders (order_id, order_date, customer_name, region, channel, product_category, gross_amount_idr, discount_idr, net_revenue_idr, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const ordersData = [
      // This week (0..5 days ago)
      ['ORD-2401', isoDateDaysAgo(0), 'PT Nusantara FinTech', 'Jabodetabek', 'Direct Sales', 'AI Platform License', 65_000_000, 3_000_000, 62_000_000, 'completed'],
      ['ORD-2402', isoDateDaysAgo(1), 'PT Energi Hijau ID', 'Jabodetabek', 'Direct Sales', 'Enterprise Governance', 84_000_000, 4_000_000, 80_000_000, 'completed'],
      ['ORD-2403', isoDateDaysAgo(2), 'CV Sinar Logistik', 'Jawa Timur', 'Partner', 'Automation Suite', 28_500_000, 1_500_000, 27_000_000, 'completed'],
      ['ORD-2404', isoDateDaysAgo(3), 'PT Medika Digital', 'Jawa Barat', 'Direct Sales', 'RAG Knowledge Pack', 44_000_000, 2_000_000, 42_000_000, 'completed'],
      ['ORD-2405', isoDateDaysAgo(4), 'Karya Retail Group', 'Sumatera', 'Self-Serve Web', 'AI Platform License', 19_500_000, 500_000, 19_000_000, 'completed'],
      ['ORD-2406', isoDateDaysAgo(5), 'Studio Kreatif Bali', 'Bali & Nusra', 'Self-Serve Web', 'Automation Suite', 12_000_000, 0, 12_000_000, 'completed'],
      ['ORD-2407', isoDateDaysAgo(2), 'CV Uji Batal', 'Jabodetabek', 'Self-Serve Web', 'AI Platform License', 9_000_000, 0, 9_000_000, 'cancelled'],
      // Last week (8..12 days ago)
      ['ORD-2390', isoDateDaysAgo(8), 'PT Nusantara FinTech', 'Jabodetabek', 'Direct Sales', 'AI Platform License', 52_000_000, 2_000_000, 50_000_000, 'completed'],
      ['ORD-2391', isoDateDaysAgo(9), 'PT Medika Digital', 'Jawa Barat', 'Direct Sales', 'Enterprise Governance', 48_000_000, 3_000_000, 45_000_000, 'completed'],
      ['ORD-2392', isoDateDaysAgo(10), 'CV Sinar Logistik', 'Jawa Timur', 'Partner', 'RAG Knowledge Pack', 31_000_000, 1_000_000, 30_000_000, 'completed'],
      ['ORD-2393', isoDateDaysAgo(12), 'Karya Retail Group', 'Sumatera', 'Self-Serve Web', 'Automation Suite', 21_000_000, 0, 21_000_000, 'completed'],
      // Earlier this month (16..24 days ago)
      ['ORD-2375', isoDateDaysAgo(17), 'PT Energi Hijau ID', 'Jabodetabek', 'Direct Sales', 'AI Platform License', 74_000_000, 4_000_000, 70_000_000, 'completed'],
      ['ORD-2376', isoDateDaysAgo(21), 'Studio Kreatif Bali', 'Bali & Nusra', 'Self-Serve Web', 'RAG Knowledge Pack', 14_500_000, 500_000, 14_000_000, 'completed'],
    ];
    for (const row of ordersData) insertOrder.run(...row);

    const insertInv = sdb.prepare(
      'INSERT INTO invoices (invoice_id, order_id, customer_name, due_date, paid_date, amount_idr, payment_status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const invoicesData = [
      ['INV-9001', 'ORD-2401', 'PT Nusantara FinTech', isoDateDaysAgo(-7), isoDateDaysAgo(0), 62_000_000, 'paid'],
      ['INV-9002', 'ORD-2402', 'PT Energi Hijau ID', isoDateDaysAgo(-10), null, 80_000_000, 'unpaid'],
      ['INV-9003', 'ORD-2403', 'CV Sinar Logistik', isoDateDaysAgo(1), null, 27_000_000, 'overdue'],
      ['INV-9004', 'ORD-2404', 'PT Medika Digital', isoDateDaysAgo(-5), isoDateDaysAgo(1), 42_000_000, 'paid'],
      ['INV-9005', 'ORD-2405', 'Karya Retail Group', isoDateDaysAgo(3), null, 19_000_000, 'overdue'],
      ['INV-9006', 'ORD-2406', 'Studio Kreatif Bali', isoDateDaysAgo(-2), isoDateDaysAgo(3), 12_000_000, 'paid'],
    ];
    for (const row of invoicesData) insertInv.run(...row);

    const insertTicket = sdb.prepare(
      'INSERT INTO support_tickets (ticket_id, created_at, customer_name, priority, category, status, resolution_minutes) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const ticketsData = [
      ['TKT-501', isoDateDaysAgo(0), 'PT Nusantara FinTech', 'urgent', 'Payment Gateway', 'open', 18],
      ['TKT-502', isoDateDaysAgo(1), 'PT Energi Hijau ID', 'high', 'SSO Integration', 'resolved', 42],
      ['TKT-503', isoDateDaysAgo(2), 'CV Sinar Logistik', 'urgent', 'Webhook Timeout', 'resolved', 24],
      ['TKT-504', isoDateDaysAgo(3), 'PT Medika Digital', 'normal', 'RAG Indexing', 'resolved', 65],
      ['TKT-505', isoDateDaysAgo(4), 'Karya Retail Group', 'low', 'Report Export', 'resolved', 90],
    ];
    for (const row of ticketsData) insertTicket.run(...row);
  } finally {
    sdb.close();
  }

  return sampleDbPath;
}

export function ensureDataSourcesSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS data_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      connection_uri TEXT NOT NULL,
      auth_header_name TEXT NOT NULL DEFAULT '',
      auth_header_value TEXT NOT NULL DEFAULT '',
      endpoints_json TEXT NOT NULL DEFAULT '[]',
      tables_json TEXT NOT NULL DEFAULT '[]',
      schema_summary TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_tested_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'untested',
      last_error TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const samplePath = ensureSampleAnalyticsDatabase();
  const countRow = db.prepare('SELECT COUNT(*) AS c FROM data_sources').get() as { c: number };
  if (Number(countRow?.c || 0) === 0) {
    const now = new Date().toISOString();

    const sampleTables: DataSourceTableSchema[] = [
      {
        name: 'sales_orders',
        columns: [
          'order_id',
          'order_date',
          'customer_name',
          'region',
          'channel',
          'product_category',
          'gross_amount_idr',
          'discount_idr',
          'net_revenue_idr',
          'status',
        ],
        rowCountEstimate: 13,
      },
      {
        name: 'customers',
        columns: ['customer_id', 'company_name', 'segment', 'city', 'account_owner', 'mrr_idr', 'status'],
        rowCountEstimate: 6,
      },
      {
        name: 'invoices',
        columns: ['invoice_id', 'order_id', 'customer_name', 'due_date', 'paid_date', 'amount_idr', 'payment_status'],
        rowCountEstimate: 6,
      },
      {
        name: 'support_tickets',
        columns: ['ticket_id', 'created_at', 'customer_name', 'priority', 'category', 'status', 'resolution_minutes'],
        rowCountEstimate: 5,
      },
    ];

    db.prepare(
      `INSERT INTO data_sources (
        id, name, kind, description, tags_json, connection_uri,
        auth_header_name, auth_header_value, endpoints_json, tables_json,
        schema_summary, enabled, last_tested_at, last_status, last_error,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'ds_sample_sales_db',
      'Sales & Finance Analytics DB',
      'sqlite',
      'Read-only enterprise analytics database covering sales orders, weekly/monthly revenue (IDR), invoices, customer MRR, and support tickets.',
      JSON.stringify(['revenue', 'sales', 'orders', 'omzet', 'invoices', 'customers', 'tickets', 'finance']),
      samplePath,
      '',
      '',
      JSON.stringify([]),
      JSON.stringify(sampleTables),
      'sales_orders(order_id, order_date, customer_name, region, channel, product_category, net_revenue_idr, status); customers(company_name, segment, city, mrr_idr); invoices(invoice_id, amount_idr, payment_status); support_tickets(ticket_id, priority, status, resolution_minutes)',
      1,
      now,
      'connected',
      null,
      'system',
      now,
      now
    );

    const sampleEndpoints: DataSourceEndpointDef[] = [
      {
        path: '/revenue-summary',
        description: 'Live commerce KPI summary: weekly & monthly net revenue, active orders, and week-over-week growth',
        sampleParams: { period: 'this_week' },
      },
      {
        path: '/channel-breakdown',
        description: 'Revenue and conversion breakdown across Direct Sales, Partner, and Self-Serve Web channels',
        sampleParams: { period: 'this_week' },
      },
      {
        path: '/receivables-health',
        description: 'Real-time unpaid and overdue invoice totals from ERP billing service',
      },
    ];

    db.prepare(
      `INSERT INTO data_sources (
        id, name, kind, description, tags_json, connection_uri,
        auth_header_name, auth_header_value, endpoints_json, tables_json,
        schema_summary, enabled, last_tested_at, last_status, last_error,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'ds_sample_erp_api',
      'Commerce Operations REST API',
      'rest_api',
      'Read-only GET REST API providing real-time revenue KPI comparisons, channel breakdown, and billing receivables health.',
      JSON.stringify(['revenue', 'kpi', 'channel', 'erp', 'billing', 'api', 'realtime']),
      'internal://demo-erp',
      'X-API-Key',
      '',
      JSON.stringify(sampleEndpoints),
      JSON.stringify([]),
      'GET /revenue-summary | GET /channel-breakdown | GET /receivables-health',
      1,
      now,
      'connected',
      null,
      'system',
      now,
      now
    );
  }

  // Ensure built-in live Prometheus observability connector exists (also upgrades existing DBs seamlessly)
  const promExists = db
    .prepare('SELECT id FROM data_sources WHERE id = ?')
    .get('ds_arahint_prometheus') as { id: string } | undefined;
  if (!promExists) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO data_sources (
        id, name, kind, description, tags_json, connection_uri,
        auth_header_name, auth_header_value, endpoints_json, tables_json,
        schema_summary, enabled, last_tested_at, last_status, last_error,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'ds_arahint_prometheus',
      'Arahint Live Prometheus (Host SRE)',
      'prometheus',
      'Built-in read-only Prometheus PromQL connector exposing live HTTP latency, LLM tokens/cost, guardrail blocks, workflow runs, and host memory metrics.',
      JSON.stringify(['prometheus', 'metrics', 'latency', 'uptime', 'tokens', 'sre', 'monitoring', 'cpu', 'memory']),
      'internal://arahint-prometheus',
      '',
      '',
      JSON.stringify([
        { path: 'arahint_http_requests_total', description: 'Live HTTP API request counts grouped by route & status' },
        { path: 'arahint_llm_tokens_total', description: 'Total LLM prompt & completion tokens consumed' },
        { path: 'arahint_datasource_queries_total', description: 'Read-only data source query counts and blocked writes' },
      ]),
      JSON.stringify([]),
      'PromQL: arahint_http_requests_total | arahint_llm_tokens_total | arahint_process_uptime_seconds | arahint_datasource_queries_total',
      1,
      now,
      'connected',
      null,
      'system',
      now,
      now
    );
  }
}

export function listDataSources(): DataSourceRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM data_sources ORDER BY enabled DESC, created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapDataSourceRow);
}

export function getDataSourceById(id: string): DataSourceRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM data_sources WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapDataSourceRow(row) : null;
}

export function createDataSourceRecord(input: {
  name: string;
  kind: DataSourceKind;
  description: string;
  tags: string[];
  connectionUri: string;
  authHeaderName?: string;
  authHeaderValue?: string;
  endpoints?: DataSourceEndpointDef[];
  tables?: DataSourceTableSchema[];
  schemaSummary?: string;
  enabled?: boolean;
  createdBy: string;
}): DataSourceRecord {
  const db = getDb();
  const id = `ds_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();
  const endpoints = input.endpoints || [];
  const tables = input.tables || [];
  const schemaSummary =
    input.schemaSummary ||
    (input.kind === 'rest_api'
      ? endpoints.map((e) => `GET ${e.path}`).join(' | ')
      : tables.map((t) => `${t.name}(${t.columns.slice(0, 6).join(', ')})`).join('; '));

  db.prepare(
    `INSERT INTO data_sources (
      id, name, kind, description, tags_json, connection_uri,
      auth_header_name, auth_header_value, endpoints_json, tables_json,
      schema_summary, enabled, last_tested_at, last_status, last_error,
      created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.name.trim(),
    input.kind,
    input.description.trim(),
    JSON.stringify(input.tags),
    input.connectionUri.trim(),
    (input.authHeaderName || '').trim(),
    (input.authHeaderValue || '').trim(),
    JSON.stringify(endpoints),
    JSON.stringify(tables),
    schemaSummary,
    input.enabled === false ? 0 : 1,
    null,
    'untested',
    null,
    input.createdBy,
    now,
    now
  );

  return getDataSourceById(id)!;
}

export function updateDataSourceRecord(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    tags: string[];
    connectionUri: string;
    authHeaderName: string;
    authHeaderValue: string;
    endpoints: DataSourceEndpointDef[];
    tables: DataSourceTableSchema[];
    schemaSummary: string;
    enabled: boolean;
    lastTestedAt: string | null;
    lastStatus: 'connected' | 'error' | 'untested';
    lastError: string | null;
  }>
): DataSourceRecord | null {
  const existing = getDataSourceById(id);
  if (!existing) return null;

  const nextEndpoints = patch.endpoints ?? existing.endpoints;
  const nextTables = patch.tables ?? existing.tables;
  const nextSchemaSummary =
    patch.schemaSummary ??
    (existing.kind === 'rest_api'
      ? nextEndpoints.map((e) => `GET ${e.path}`).join(' | ')
      : nextTables.length > 0
        ? nextTables.map((t) => `${t.name}(${t.columns.slice(0, 8).join(', ')})`).join('; ')
        : existing.schemaSummary);

  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(
    `UPDATE data_sources SET
      name = ?,
      description = ?,
      tags_json = ?,
      connection_uri = ?,
      auth_header_name = ?,
      auth_header_value = ?,
      endpoints_json = ?,
      tables_json = ?,
      schema_summary = ?,
      enabled = ?,
      last_tested_at = ?,
      last_status = ?,
      last_error = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    patch.name !== undefined ? patch.name.trim() : existing.name,
    patch.description !== undefined ? patch.description.trim() : existing.description,
    JSON.stringify(patch.tags ?? existing.tags),
    patch.connectionUri !== undefined ? patch.connectionUri.trim() : existing.connectionUri,
    patch.authHeaderName !== undefined ? patch.authHeaderName.trim() : existing.authHeaderName,
    patch.authHeaderValue !== undefined ? patch.authHeaderValue.trim() : existing.authHeaderValue,
    JSON.stringify(nextEndpoints),
    JSON.stringify(nextTables),
    nextSchemaSummary,
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
    patch.lastTestedAt !== undefined ? patch.lastTestedAt : existing.lastTestedAt,
    patch.lastStatus !== undefined ? patch.lastStatus : existing.lastStatus,
    patch.lastError !== undefined ? patch.lastError : existing.lastError,
    now,
    id
  );

  return getDataSourceById(id);
}

export function deleteDataSourceRecord(id: string): boolean {
  const res = getDb().prepare('DELETE FROM data_sources WHERE id = ?').run(id);
  return Number(res.changes || 0) > 0;
}
