import crypto from 'node:crypto';
import type { AuditCategory, AuditLogRecord, AuditOutcome, AuditSeverity } from '../types.ts';
import { getDb } from './database.ts';

const SENSITIVE_KEY_PATTERN = /(?:password|secret|token|apiKey|api_key|authorization|cookie|connectionUri|authHeaderValue|credential)/i;

function sanitizeMetadataValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeMetadataValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMetadataValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function mapAuditRow(row: Record<string, unknown>): AuditLogRecord {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.metadata_json || '{}'));
    if (parsed && typeof parsed === 'object') metadata = parsed as Record<string, unknown>;
  } catch {
    metadata = {};
  }

  return {
    id: String(row.id),
    requestId: String(row.request_id || ''),
    timestamp: String(row.timestamp),
    category: (String(row.category || 'system') as AuditCategory),
    action: String(row.action || ''),
    severity: (String(row.severity || 'info') as AuditSeverity),
    outcome: (String(row.outcome || 'success') as AuditOutcome),
    actorId: row.actor_id ? String(row.actor_id) : null,
    actorEmail: row.actor_email ? String(row.actor_email) : null,
    actorRole: row.actor_role ? String(row.actor_role) : null,
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    resourceType: row.resource_type ? String(row.resource_type) : null,
    resourceId: row.resource_id ? String(row.resource_id) : null,
    httpMethod: row.http_method ? String(row.http_method) : null,
    httpPath: row.http_path ? String(row.http_path) : null,
    httpStatus: row.http_status !== null && row.http_status !== undefined ? Number(row.http_status) : null,
    ipAddress: row.ip_address ? String(row.ip_address) : null,
    userAgent: row.user_agent ? String(row.user_agent) : null,
    durationMs: Number(row.duration_ms || 0),
    summary: String(row.summary || ''),
    metadata,
  };
}

export function ensureAuditSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL DEFAULT '',
      timestamp TEXT NOT NULL,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      outcome TEXT NOT NULL DEFAULT 'success',
      actor_id TEXT,
      actor_email TEXT,
      actor_role TEXT,
      tenant_id TEXT,
      resource_type TEXT,
      resource_id TEXT,
      http_method TEXT,
      http_path TEXT,
      http_status INTEGER,
      ip_address TEXT,
      user_agent TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_cat ON audit_logs(category, outcome);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
  `);
}

export interface RecordAuditEventInput {
  requestId?: string;
  category: AuditCategory;
  action: string;
  severity?: AuditSeverity;
  outcome?: AuditOutcome;
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  tenantId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  httpMethod?: string | null;
  httpPath?: string | null;
  httpStatus?: number | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  durationMs?: number;
  summary: string;
  metadata?: Record<string, unknown>;
}

export function recordAuditEvent(input: RecordAuditEventInput): AuditLogRecord {
  const db = getDb();
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  const timestamp = new Date().toISOString();
  const safeMeta = sanitizeMetadataValue(input.metadata || {}) as Record<string, unknown>;

  db.prepare(
    `INSERT INTO audit_logs (
      id, request_id, timestamp, category, action, severity, outcome,
      actor_id, actor_email, actor_role, tenant_id,
      resource_type, resource_id, http_method, http_path, http_status,
      ip_address, user_agent, duration_ms, summary, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.requestId || crypto.randomUUID().slice(0, 12),
    timestamp,
    input.category,
    input.action,
    input.severity || 'info',
    input.outcome || 'success',
    input.actorId ?? null,
    input.actorEmail ?? null,
    input.actorRole ?? null,
    input.tenantId ?? null,
    input.resourceType ?? null,
    input.resourceId ?? null,
    input.httpMethod ?? null,
    input.httpPath ?? null,
    input.httpStatus ?? null,
    input.ipAddress ?? null,
    input.userAgent ? input.userAgent.slice(0, 240) : null,
    Math.max(0, Math.round(input.durationMs || 0)),
    input.summary.slice(0, 400),
    JSON.stringify(safeMeta)
  );

  return {
    id,
    requestId: input.requestId || '',
    timestamp,
    category: input.category,
    action: input.action,
    severity: input.severity || 'info',
    outcome: input.outcome || 'success',
    actorId: input.actorId ?? null,
    actorEmail: input.actorEmail ?? null,
    actorRole: input.actorRole ?? null,
    tenantId: input.tenantId ?? null,
    resourceType: input.resourceType ?? null,
    resourceId: input.resourceId ?? null,
    httpMethod: input.httpMethod ?? null,
    httpPath: input.httpPath ?? null,
    httpStatus: input.httpStatus ?? null,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    durationMs: Math.max(0, Math.round(input.durationMs || 0)),
    summary: input.summary,
    metadata: safeMeta,
  };
}

export function queryAuditLogs(filters: {
  category?: string;
  severity?: string;
  outcome?: string;
  search?: string;
  limit?: number;
  offset?: number;
}): { logs: AuditLogRecord[]; total: number } {
  const db = getDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.category && filters.category !== 'all') {
    clauses.push('category = ?');
    params.push(filters.category);
  }
  if (filters.severity && filters.severity !== 'all') {
    clauses.push('severity = ?');
    params.push(filters.severity);
  }
  if (filters.outcome && filters.outcome !== 'all') {
    clauses.push('outcome = ?');
    params.push(filters.outcome);
  }
  if (filters.search && filters.search.trim()) {
    const like = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      '(LOWER(action) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(COALESCE(actor_email, \'\')) LIKE ? OR LOWER(COALESCE(http_path, \'\')) LIKE ? OR LOWER(request_id) LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filters.limit || 100), 1), 500);
  const offset = Math.max(Number(filters.offset || 0), 0);

  const countRow = db
    .prepare(`SELECT COUNT(*) AS c FROM audit_logs ${whereSql}`)
    .get(...params) as { c: number };

  const rows = db
    .prepare(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  return {
    logs: rows.map(mapAuditRow),
    total: Number(countRow?.c || 0),
  };
}

export function getAuditLogStats(): {
  totalEvents: number;
  last24hEvents: number;
  blockedOrDeniedEvents: number;
  errorEvents: number;
  byCategory: Array<{ category: string; count: number }>;
  byOutcome: Array<{ outcome: string; count: number }>;
} {
  const db = getDb();
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const totals = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END) AS last24h,
         SUM(CASE WHEN outcome IN ('blocked', 'denied') THEN 1 ELSE 0 END) AS blocked_denied,
         SUM(CASE WHEN outcome = 'error' OR severity IN ('error', 'critical') THEN 1 ELSE 0 END) AS errors
       FROM audit_logs`
    )
    .get(since24h) as Record<string, number>;

  const byCategory = db
    .prepare('SELECT category, COUNT(*) AS count FROM audit_logs GROUP BY category ORDER BY count DESC')
    .all() as Array<{ category: string; count: number }>;

  const byOutcome = db
    .prepare('SELECT outcome, COUNT(*) AS count FROM audit_logs GROUP BY outcome ORDER BY count DESC')
    .all() as Array<{ outcome: string; count: number }>;

  return {
    totalEvents: Number(totals?.total || 0),
    last24hEvents: Number(totals?.last24h || 0),
    blockedOrDeniedEvents: Number(totals?.blocked_denied || 0),
    errorEvents: Number(totals?.errors || 0),
    byCategory: byCategory.map((r) => ({ category: String(r.category), count: Number(r.count) })),
    byOutcome: byOutcome.map((r) => ({ outcome: String(r.outcome), count: Number(r.count) })),
  };
}

export function getAuditCountsByCategoryOutcome(): Array<{
  category: string;
  outcome: string;
  count: number;
}> {
  const db = getDb();
  const rows = db
    .prepare('SELECT category, outcome, COUNT(*) AS count FROM audit_logs GROUP BY category, outcome')
    .all() as Array<{ category: string; outcome: string; count: number }>;
  return rows.map((r) => ({
    category: String(r.category),
    outcome: String(r.outcome),
    count: Number(r.count),
  }));
}
