import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { config } from './server/config.ts';
import { ensureAuditSchema, recordAuditEvent } from './server/db/auditDb.ts';
import { getDb, markStaleRunningChatJobsFailed } from './server/db/database.ts';
import { ensureDataSourcesSchema } from './server/db/dataSourcesDb.ts';
import { ensureExtensionsSchema } from './server/db/extensionsDb.ts';
import { ensureWorkflowsSchema } from './server/db/workflowsDb.ts';
import { buildOpenApiDocument } from './server/lib/openApiSpec.ts';
import { requireAuth } from './server/middleware/auth.ts';
import { observabilityMiddleware } from './server/middleware/observability.ts';
import { adminRouter } from './server/routes/admin.ts';
import { authRouter } from './server/routes/auth.ts';
import {
  chatsRouter,
  handleOpenWebUICompletion,
  openaiGatewayRouter,
} from './server/routes/chats.ts';
import { dataSourcesRouter } from './server/routes/dataSources.ts';
import { functionsRouter } from './server/routes/functions.ts';
import { governanceRouter } from './server/routes/governance.ts';
import { knowledgeRouter } from './server/routes/knowledge.ts';
import { modelProfilesRouter, modelsRouter } from './server/routes/models.ts';
import { handlePrometheusScrape, observabilityRouter } from './server/routes/observability.ts';
import { providersRouter } from './server/routes/providers.ts';
import { skillsRouter } from './server/routes/skills.ts';
import { tokensRouter } from './server/routes/tokens.ts';
import { toolsRouter } from './server/routes/tools.ts';
import { webhooksRouter, workflowsRouter } from './server/routes/workflows.ts';
import { startWorkflowScheduler } from './server/services/workflowRunner.ts';
import {
  ensurePgVectorSchema,
  syncAllLocalChunksToPgVector,
} from './server/services/pgVectorStore.ts';

async function startHostServer() {
  // Initialize database tables, governance extensions, audit trail, read-only data connectors, & workflow automation tables
  getDb();
  markStaleRunningChatJobsFailed();
  ensureExtensionsSchema();
  ensureWorkflowsSchema();
  ensureAuditSchema();
  ensureDataSourcesSchema();
  startWorkflowScheduler();
  void ensurePgVectorSchema()
    .then((ready) => {
      if (ready) return syncAllLocalChunksToPgVector();
    })
    .catch(() => {});

  recordAuditEvent({
    category: 'system',
    action: 'system.server.started',
    severity: 'info',
    outcome: 'success',
    summary: `Arahint Intelligence host server initialized (Node ${process.version})`,
    metadata: { port: config.port, prometheusTokenEnabled: Boolean(config.prometheusScrapeToken) },
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  const corsOrigin = (process.env.CORS_ORIGIN || '').trim();
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Normalize duplicate /api/api/* prefix (e.g. when VITE_API_BASE_URL=/api is set in .env)
  app.use((req, _res, next) => {
    while (
      req.url === '/api/api' ||
      req.url.startsWith('/api/api/') ||
      req.url.startsWith('/api/api?')
    ) {
      req.url = req.url.slice(4);
    }
    next();
  });

  app.use(express.json({ limit: '16mb' }));
  app.use(observabilityMiddleware);

  // Prometheus 0.0.4 Text Exposition Scrape Endpoint
  app.get('/metrics', handlePrometheusScrape);

  // Health probe
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      runtime: 'host-node-express',
      nodeVersion: process.version,
    });
  });

  // Live OpenAPI 3.1.0 Specification (OpenWebUI-compatible + Admin Provisioning + Observability + Data Connectors)
  app.get('/api/openapi.json', (req, res) => {
    const protocol = req.protocol || 'http';
    const host = req.get('host') || `localhost:${config.port}`;
    res.json(buildOpenApiDocument(`${protocol}://${host}`));
  });

  // Modular API Routers
  app.use('/api/auth', authRouter);
  app.use('/api/tokens', tokensRouter);
  app.use('/api/providers', providersRouter);
  app.use('/api/models', modelsRouter);
  app.use('/api/knowledge', knowledgeRouter);
  app.use('/api/tools', toolsRouter);
  app.use('/api/skills', skillsRouter);
  app.use('/api/functions', functionsRouter);
  app.use('/api/governance', governanceRouter);
  app.use('/api/observability', observabilityRouter);
  app.use('/api/datasources', dataSourcesRouter);
  app.use('/api/workflows', workflowsRouter);
  app.use('/api/webhooks', webhooksRouter);
  app.use('/api/chats', chatsRouter);

  // OpenWebUI-aligned API Specification & Admin Provisioning Endpoints
  app.use('/api/v1/auths', authRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/models/profiles', modelProfilesRouter);
  app.use('/api/v1/skills', skillsRouter);
  app.use('/api/v1/functions', functionsRouter);
  app.use('/api/v1/governance', governanceRouter);
  app.use('/api/v1/observability', observabilityRouter);
  app.use('/api/v1/datasources', dataSourcesRouter);
  app.use('/api/v1/workflows', workflowsRouter);
  app.post('/api/chat/completions', requireAuth('chat:write'), handleOpenWebUICompletion);
  app.use('/api/v1', openaiGatewayRouter);

  // Return clean JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const apiOnly = process.env.API_ONLY === 'true';
  const httpServer = http.createServer(app);

  if (!apiOnly && !isProd) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: disableHmr ? false : { server: httpServer },
        ws: { server: httpServer },
        watch: disableHmr ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!apiOnly) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(`Arahint Intelligence (AI) host server listening on http://0.0.0.0:${config.port}`);
  });
}

startHostServer().catch((err) => {
  console.error('Failed to start Arahint Intelligence (AI) host server:', err);
  process.exit(1);
});
