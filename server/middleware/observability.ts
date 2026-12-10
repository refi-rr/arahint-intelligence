import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { recordAuditEvent } from '../db/auditDb.ts';
import { runtimeMetrics } from '../lib/prometheusMetrics.ts';
import type { AuditCategory, AuditOutcome, AuditSeverity } from '../types.ts';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

function classifyPathCategory(rawPath: string): AuditCategory {
  if (rawPath.startsWith('/api/auth') || rawPath.startsWith('/api/v1/auths')) return 'auth';
  if (rawPath.startsWith('/api/chats') || rawPath.startsWith('/api/v1/chat') || rawPath.startsWith('/api/chat')) {
    return 'chat';
  }
  if (rawPath.startsWith('/api/governance') || rawPath.startsWith('/api/v1/governance')) return 'governance';
  if (rawPath.startsWith('/api/datasources') || rawPath.startsWith('/api/v1/datasources')) return 'datasource';
  if (rawPath.startsWith('/api/workflows') || rawPath.startsWith('/api/v1/workflows') || rawPath.startsWith('/api/webhooks')) {
    return 'workflow';
  }
  if (
    rawPath.startsWith('/api/v1/admin') ||
    rawPath.startsWith('/api/tokens') ||
    rawPath.startsWith('/api/providers') ||
    rawPath.startsWith('/api/models') ||
    rawPath.startsWith('/api/v1/models')
  ) {
    return 'admin';
  }
  if (rawPath.startsWith('/api/knowledge')) return 'knowledge';
  if (rawPath.startsWith('/api/tools') || rawPath.startsWith('/api/skills') || rawPath.startsWith('/api/functions')) {
    return 'tools';
  }
  return 'system';
}

/**
 * Global observability middleware:
 * - Assigns correlation `X-Request-Id` to every HTTP request
 * - Records live Prometheus HTTP request counters, latency histograms, and in-flight gauge
 * - Automatically writes comprehensive structured audit trail entries for all state mutations,
 *   authentication/authorization failures (401/403), governance blocks (429/503), and server errors (5xx)
 */
export function observabilityMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = Date.now();
  const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  const requestId = incomingId && incomingId.length <= 64 ? incomingId : crypto.randomUUID().slice(0, 16);
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const reqPath = (req.originalUrl || req.url || '/').split('?')[0];
  const trackMetrics = reqPath === '/metrics' || reqPath.startsWith('/api/');

  if (trackMetrics) {
    runtimeMetrics.incInFlight();
  }

  res.on('finish', () => {
    const durationMs = Date.now() - started;
    const status = res.statusCode;

    if (trackMetrics) {
      runtimeMetrics.decInFlight();
      runtimeMetrics.recordHttpRequest(req.method, reqPath, status, durationMs);
    }

    // Skip static asset noise & self-polling GETs (unless auth failed or errored)
    if (!reqPath.startsWith('/api/')) return;
    if (reqPath === '/api/health' && status < 400) return;

    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    const isSecurityOrFailure = status === 401 || status === 403 || status === 429 || status >= 500;
    const isAuditSelfRead = reqPath.startsWith('/api/observability') && req.method === 'GET' && status < 400;

    if (!isMutation && !isSecurityOrFailure) return;
    if (isAuditSelfRead) return;

    const category = classifyPathCategory(reqPath);
    let outcome: AuditOutcome = 'success';
    let severity: AuditSeverity = 'info';

    if (status === 401 || status === 403) {
      outcome = 'denied';
      severity = 'warn';
    } else if (status === 422 || status === 429 || status === 503) {
      outcome = 'blocked';
      severity = status === 503 ? 'critical' : 'warn';
    } else if (status >= 400) {
      outcome = 'error';
      severity = status >= 500 ? 'error' : 'warn';
    }

    const user = req.auth?.user;
    const clientIp =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : req.ip) || 'host';

    try {
      recordAuditEvent({
        requestId,
        category,
        action: `http.${req.method.toLowerCase()}.${category}`,
        severity,
        outcome,
        actorId: user?.id || null,
        actorEmail: user?.email || null,
        actorRole: user?.role || null,
        tenantId: user?.tenantId || null,
        httpMethod: req.method,
        httpPath: reqPath,
        httpStatus: status,
        ipAddress: clientIp,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        durationMs,
        summary: `${req.method} ${reqPath} → HTTP ${status} (${durationMs}ms)`,
        metadata: {
          authType: req.auth?.authType || 'anonymous',
          queryKeys: Object.keys(req.query || {}),
        },
      });
    } catch {
      // Never crash HTTP response lifecycle if audit write encounters transient lock
    }
  });

  next();
}
