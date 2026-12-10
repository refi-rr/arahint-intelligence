import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { config } from '../config.ts';
import { getAuditLogStats, queryAuditLogs } from '../db/auditDb.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';
import { buildPrometheusExposition } from '../services/metricsService.ts';

export const observabilityRouter = Router();

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Scrapeable Prometheus Text Exposition Endpoint (`GET /metrics`).
 * When PROMETHEUS_SCRAPE_TOKEN is set on the host server, requires `Authorization: Bearer <token>`.
 */
export function handlePrometheusScrape(req: Request, res: Response): void {
  if (config.prometheusScrapeToken) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !safeTimingEqual(token, config.prometheusScrapeToken)) {
      res.status(401).type('text/plain').send('# Unauthorized: valid PROMETHEUS_SCRAPE_TOKEN required\n');
      return;
    }
  }

  const { prometheusText } = buildPrometheusExposition();
  res
    .status(200)
    .setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
    .setHeader('Cache-Control', 'no-store')
    .send(prometheusText);
}

// Structured Prometheus summary + raw exposition preview for Admin Observability UI
observabilityRouter.get('/metrics-summary', requireAuth(), requireAdmin, (_req: Request, res: Response) => {
  const { prometheusText, summary } = buildPrometheusExposition();
  res.json({
    ...summary,
    prometheusText,
  });
});

// Comprehensive filterable Audit Trail
observabilityRouter.get('/audit-logs', requireAuth(), requireAdmin, (req: Request, res: Response) => {
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
  const outcome = typeof req.query.outcome === 'string' ? req.query.outcome : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const limit = Number(req.query.limit || 100);
  const offset = Number(req.query.offset || 0);

  const result = queryAuditLogs({ category, severity, outcome, search, limit, offset });
  const stats = getAuditLogStats();
  res.json({
    logs: result.logs,
    total: result.total,
    stats,
  });
});

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection (=, +, -, @)
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

// Export Audit Trail as SIEM-ready JSONL or CSV
observabilityRouter.get('/audit-logs/export', requireAuth(), requireAdmin, (req: Request, res: Response) => {
  const format = String(req.query.format || 'jsonl').toLowerCase();
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
  const outcome = typeof req.query.outcome === 'string' ? req.query.outcome : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;

  const { logs } = queryAuditLogs({ category, severity, outcome, search, limit: 500, offset: 0 });
  const stamp = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const header = [
      'timestamp',
      'requestId',
      'category',
      'action',
      'severity',
      'outcome',
      'actorEmail',
      'actorRole',
      'httpMethod',
      'httpPath',
      'httpStatus',
      'durationMs',
      'ipAddress',
      'summary',
    ].join(',');
    const rows = logs.map((l) =>
      [
        l.timestamp,
        l.requestId,
        l.category,
        l.action,
        l.severity,
        l.outcome,
        l.actorEmail || '',
        l.actorRole || '',
        l.httpMethod || '',
        l.httpPath || '',
        l.httpStatus ?? '',
        l.durationMs,
        l.ipAddress || '',
        l.summary,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    res
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="arahint-audit-${stamp}.csv"`)
      .send([header, ...rows].join('\n'));
    return;
  }

  const ndjson = logs.map((l) => JSON.stringify(l)).join('\n');
  res
    .status(200)
    .setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    .setHeader('Content-Disposition', `attachment; filename="arahint-audit-${stamp}.jsonl"`)
    .send(ndjson);
});
