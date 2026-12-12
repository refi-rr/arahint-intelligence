import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.ts';
import { recordAuditEvent } from '../db/auditDb.ts';
import {
  createDataSourceRecord,
  deleteDataSourceRecord,
  getDataSourceById,
  listDataSources,
  toPublicDataSource,
  updateDataSourceRecord,
} from '../db/dataSourcesDb.ts';
import { INTEGRATION_PRESETS } from '../lib/connectorGuards.ts';
import { resolveSafeSqlitePath } from '../lib/readOnlySqlGuard.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import { requireAdmin, requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import { runSmartDataQuery } from '../services/dataIntentRouter.ts';
import {
  executeReadOnlyApiOnSource,
  executeReadOnlySqlOnSource,
  testAndIntrospectDataSource,
} from '../services/dataSourceExecutor.ts';
import {
  executeReadOnlyElasticsearch,
  executeReadOnlyGraphql,
  executeReadOnlyMongo,
  executeReadOnlyPrometheus,
  executeReadOnlyRedis,
  executeReadOnlyS3DataLake,
} from '../services/multiStackExecutor.ts';
import type { DataSourceKind } from '../types.ts';

export const dataSourcesRouter = Router();
dataSourcesRouter.use(requireAuth(), requireMenuAccess('datasources'));

const endpointDefSchema = z.object({
  path: z.string().trim().min(1).max(200),
  description: z.string().trim().max(300).default(''),
});

const createDataSourceSchema = z.object({
  name: z.string().trim().min(2).max(100),
  kind: z.enum([
    'sqlite',
    'postgres',
    'mysql',
    'clickhouse',
    'mongodb',
    'redis',
    'elasticsearch',
    'graphql',
    'prometheus',
    's3_datalake',
    'rest_api',
  ]),
  description: z.string().trim().max(600).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  connectionUri: z.string().trim().min(1).max(1000),
  authHeaderName: z.string().trim().max(80).optional(),
  authHeaderValue: z.string().trim().max(500).optional(),
  endpoints: z.array(endpointDefSchema).max(30).optional(),
  enabled: z.boolean().optional(),
});

const updateDataSourceSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(600).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  connectionUri: z.string().trim().min(1).max(1000).optional(),
  authHeaderName: z.string().trim().max(80).optional(),
  authHeaderValue: z.string().trim().max(500).optional(),
  endpoints: z.array(endpointDefSchema).max(30).optional(),
  enabled: z.boolean().optional(),
});

function validateConnectorUri(kind: DataSourceKind, uri: string): string | null {
  if (kind === 'sqlite') {
    const check = resolveSafeSqlitePath({
      rawPath: uri,
      allowedBaseDirs: config.allowedSqliteDirs,
      forbiddenFilePaths: [config.dbPath],
    });
    return check.ok ? null : check.error || 'Invalid SQLite file path.';
  }
  if (kind === 'postgres') {
    return /^postgres(?:ql)?:\/\//i.test(uri)
      ? null
      : 'PostgreSQL connection string must start with postgresql:// or postgres://';
  }
  if (kind === 'mysql') {
    return /^mysql2?:\/\//i.test(uri) ? null : 'MySQL connection string must start with mysql://';
  }
  if (kind === 'mongodb') {
    return /^mongodb(?:\+srv)?:\/\//i.test(uri)
      ? null
      : 'MongoDB URI must start with mongodb:// or mongodb+srv://';
  }
  if (kind === 'redis') {
    return /^rediss?:\/\//i.test(uri)
      ? null
      : 'Redis URI must start with redis:// or rediss://';
  }
  if (kind === 's3_datalake') {
    return /^s3:\/\/[a-zA-Z0-9._-]+/i.test(uri)
      ? null
      : 'S3 Data Lake URI must start with s3://<bucket-name>/...';
  }
  if (kind === 'prometheus' && uri === 'internal://arahint-prometheus') {
    return null;
  }
  if (kind === 'rest_api' && uri === 'internal://demo-erp') {
    return null;
  }
  // HTTP-based connectors: rest_api, clickhouse, elasticsearch, graphql, prometheus
  try {
    validateSafeExternalUrl(uri, { requireHttps: false });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid external endpoint URL.';
  }
}

// Curated n8n-style Multi-Stack Integration Catalog
dataSourcesRouter.get('/catalog', requireAuth(), (_req: Request, res: Response) => {
  res.json({ presets: INTEGRATION_PRESETS });
});

// List all configured read-only data sources (credentials strictly masked)
dataSourcesRouter.get('/', requireAuth(), (_req: Request, res: Response) => {
  const sources = listDataSources().map(toPublicDataSource);
  res.json({ sources });
});

// Admin-only: Register a new read-only Database or REST API connector
dataSourcesRouter.post('/', requireAuth(), requireAdmin, async (req: Request, res: Response) => {
  const parsed = createDataSourceSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid data source payload.' });
    return;
  }

  const uriErr = validateConnectorUri(parsed.data.kind, parsed.data.connectionUri);
  if (uriErr) {
    res.status(400).json({ error: uriErr });
    return;
  }

  const user = req.auth!.user;
  const created = createDataSourceRecord({
    ...parsed.data,
    createdBy: user.email,
  });

  recordAuditEvent({
    requestId: req.requestId,
    category: 'datasource',
    action: 'datasource.created',
    severity: 'info',
    outcome: 'success',
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    tenantId: user.tenantId,
    resourceType: 'data_source',
    resourceId: created.id,
    summary: `Registered read-only ${created.kind} connector "${created.name}"`,
    metadata: { kind: created.kind, tags: created.tags },
  });

  // Auto-test & introspect right away (non-fatal if unreachable yet)
  await testAndIntrospectDataSource(created, {
    userId: user.id,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId,
    requestId: req.requestId,
  });

  const latest = getDataSourceById(created.id) || created;
  res.status(201).json({ source: toPublicDataSource(latest) });
});

// Admin-only: Update data source connector
dataSourcesRouter.patch('/:id', requireAuth(), requireAdmin, (req: Request, res: Response) => {
  const existing = getDataSourceById(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Data source not found.' });
    return;
  }
  const parsed = updateDataSourceSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.' });
    return;
  }
  if (parsed.data.connectionUri) {
    const uriErr = validateConnectorUri(existing.kind, parsed.data.connectionUri);
    if (uriErr) {
      res.status(400).json({ error: uriErr });
      return;
    }
  }
  const updated = updateDataSourceRecord(existing.id, parsed.data);
  res.json({ source: updated ? toPublicDataSource(updated) : toPublicDataSource(existing) });
});

// Admin-only: Delete data source connector
dataSourcesRouter.delete('/:id', requireAuth(), requireAdmin, (req: Request, res: Response) => {
  const ok = deleteDataSourceRecord(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Data source not found.' });
    return;
  }
  res.json({ ok: true });
});

// Admin-only: Test connection & refresh live schema introspection in read-only mode
dataSourcesRouter.post('/:id/test', requireAuth(), requireAdmin, async (req: Request, res: Response) => {
  const source = getDataSourceById(String(req.params.id));
  if (!source) {
    res.status(404).json({ error: 'Data source not found.' });
    return;
  }
  const user = req.auth!.user;
  const result = await testAndIntrospectDataSource(source, {
    userId: user.id,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId,
    requestId: req.requestId,
  });
  const latest = getDataSourceById(source.id) || source;
  res.json({
    ...result,
    source: toPublicDataSource(latest),
  });
});

// Execute an ad-hoc STRICT Read-Only SQL query or Read-Only GET API call
dataSourcesRouter.post('/:id/query', requireAuth(), async (req: Request, res: Response) => {
  const source = getDataSourceById(String(req.params.id));
  if (!source) {
    res.status(404).json({ error: 'Data source not found.' });
    return;
  }
  if (!source.enabled) {
    res.status(403).json({ error: 'This data source is currently disabled.' });
    return;
  }

  const user = req.auth!.user;
  const actor = {
    userId: user.id,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId,
    requestId: req.requestId,
  };

  if (source.kind === 'rest_api') {
    const endpointPath = String(req.body?.endpointPath || source.endpoints[0]?.path || '');
    const queryParams =
      req.body?.queryParams && typeof req.body.queryParams === 'object'
        ? (req.body.queryParams as Record<string, string>)
        : {};
    const out = await executeReadOnlyApiOnSource({ source, endpointPath, queryParams, actor });
    res.status(out.status === 'ok' ? 200 : 502).json(out);
    return;
  }

  if (source.kind === 'prometheus') {
    const promql = String(req.body?.promql || req.body?.query || req.body?.sql || 'arahint_http_requests_total');
    const out = await executeReadOnlyPrometheus({ source, promql, actor });
    res.status(out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  if (source.kind === 'graphql') {
    const query = String(req.body?.query || req.body?.sql || '');
    const variables =
      req.body?.variables && typeof req.body.variables === 'object'
        ? (req.body.variables as Record<string, unknown>)
        : undefined;
    const out = await executeReadOnlyGraphql({ source, query, variables, actor });
    res.status(out.status === 'blocked_write' ? 403 : out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  if (source.kind === 'mongodb') {
    let payload: Record<string, unknown> = {};
    if (typeof req.body?.query === 'string' && req.body.query.trim()) {
      try {
        payload = JSON.parse(req.body.query) as Record<string, unknown>;
      } catch {
        res.status(400).json({ status: 'error', error: 'MongoDB query must be valid JSON (e.g. {"collection":"orders","operation":"find","filter":{}}).' });
        return;
      }
    } else if (req.body && typeof req.body === 'object') {
      payload = req.body as Record<string, unknown>;
    }
    const out = await executeReadOnlyMongo({
      source,
      payload: {
        collection: String(payload.collection || ''),
        operation: payload.operation ? String(payload.operation) : 'find',
        filter: payload.filter as Record<string, unknown> | undefined,
        pipeline: payload.pipeline as Array<Record<string, unknown>> | undefined,
        limit: payload.limit ? Number(payload.limit) : undefined,
      },
      actor,
    });
    res.status(out.status === 'blocked_write' ? 403 : out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  if (source.kind === 'redis') {
    const rawCommand = String(req.body?.command || req.body?.query || req.body?.sql || '');
    const out = await executeReadOnlyRedis({ source, rawCommand, actor });
    res.status(out.status === 'blocked_write' ? 403 : out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  if (source.kind === 'elasticsearch') {
    const endpointPath = String(req.body?.endpointPath || '/_search');
    let bodyObj: Record<string, unknown> | undefined = undefined;
    if (typeof req.body?.query === 'string' && req.body.query.trim()) {
      try {
        bodyObj = JSON.parse(req.body.query) as Record<string, unknown>;
      } catch {
        res.status(400).json({ status: 'error', error: 'Elasticsearch query DSL must be valid JSON.' });
        return;
      }
    } else if (req.body?.body && typeof req.body.body === 'object') {
      bodyObj = req.body.body as Record<string, unknown>;
    }
    const out = await executeReadOnlyElasticsearch({ source, endpointPath, body: bodyObj, actor });
    res.status(out.status === 'blocked_write' ? 403 : out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  if (source.kind === 's3_datalake') {
    const prefixOrKey = String(req.body?.prefixOrKey || req.body?.endpointPath || req.body?.query || '');
    const out = await executeReadOnlyS3DataLake({ source, prefixOrKey, actor });
    res.status(out.status === 'ok' ? 200 : 400).json(out);
    return;
  }

  const sql = String(req.body?.sql || req.body?.query || '').trim();
  const out = await executeReadOnlySqlOnSource({ source, rawSql: sql, actor });
  if (out.status === 'blocked_write') {
    res.status(403).json(out);
    return;
  }
  res.status(out.status === 'ok' ? 200 : 400).json(out);
});

// Natural-language Smart Intent Query Router across all connected Read-Only Databases & APIs
dataSourcesRouter.post('/smart-query', requireAuth(), async (req: Request, res: Response) => {
  const question = String(req.body?.question || '').trim();
  if (!question) {
    res.status(400).json({ error: 'Question cannot be empty.' });
    return;
  }
  if (question.length > 1000) {
    res.status(400).json({ error: 'Question is too long (max 1000 characters).' });
    return;
  }

  try {
    const result = await runSmartDataQuery({
      question,
      user: req.auth!.user,
      requestId: req.requestId,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Smart data query failed.',
    });
  }
});
