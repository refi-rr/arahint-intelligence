import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  createCollectionRecord,
  createDocumentWithChunks,
  deleteCollectionRecordAny,
  deleteDocumentRecordAny,
  getCollectionByIdAny,
  getDocumentByIdAny,
  listAllCollections,
  listChunksByDocumentAny,
  listDocumentsByCollectionAny,
} from '../db/database.ts';
import { chunkText } from '../lib/ragEngine.ts';
import { requireAdmin, requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import { generateGeminiEmbeddings } from '../services/gemini.ts';
import {
  deleteCollectionFromPgVector,
  deleteDocumentFromPgVector,
  getPublicPgVectorSettings,
  searchKnowledgeHybrid,
  syncAllLocalChunksToPgVector,
  testPgVectorConnection,
  updatePgVectorSettings,
  upsertDocumentChunksToPgVector,
} from '../services/pgVectorStore.ts';
import {
  deleteDocumentObject,
  getPublicStorageSettings,
  readDocumentObject,
  storeDocumentObject,
  testS3Connection,
  updateS3Settings,
} from '../services/storage.ts';

export const knowledgeRouter = Router();
knowledgeRouter.use(requireAuth(), requireMenuAccess('knowledge'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const createCollectionSchema = z.object({
  name: z.string().trim().min(2, 'Collection name must be at least 2 characters').max(80),
  description: z.string().trim().max(300).optional().default(''),
  chunkSize: z.number().int().min(150).max(3000).optional().default(700),
  chunkOverlap: z.number().int().min(0).max(600).optional().default(120),
});

const createTextDocSchema = z.object({
  filename: z.string().trim().min(1, 'Document name is required').max(120),
  content: z.string().trim().min(10, 'Document content must be at least 10 characters').max(500000),
  mimeType: z.string().trim().optional().default('text/markdown'),
});

const ragSearchSchema = z.object({
  query: z.string().trim().min(1, 'Search query is required').max(500),
  collectionIds: z.array(z.string()).optional(),
  topK: z.number().int().min(1).max(12).optional().default(5),
});

const s3ConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().trim().max(300).optional().default(''),
  region: z.string().trim().max(64).optional().default('us-east-1'),
  bucket: z.string().trim().max(120).optional().default(''),
  accessKeyId: z.string().trim().max(200).optional().default(''),
  secretAccessKey: z.string().trim().max(300).optional().default(''),
  forcePathStyle: z.boolean().optional().default(true),
});

const pgVectorConfigSchema = z.object({
  enabled: z.boolean(),
  host: z.string().trim().min(1).max(200),
  port: z.number().int().min(1).max(65535).optional().default(5432),
  database: z.string().trim().min(1).max(120),
  user: z.string().trim().min(1).max(120),
  password: z.string().max(300).optional().default(''),
  ssl: z.boolean().optional().default(false),
});

// Collections
knowledgeRouter.get('/collections', requireAuth('knowledge:read'), (_req, res) => {
  const collections = listAllCollections();
  res.json({ collections });
});

knowledgeRouter.post('/collections', requireAuth('knowledge:write'), (req, res) => {
  const parsed = createCollectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid collection input.' });
    return;
  }
  const collection = createCollectionRecord({
    userId: req.auth!.user.id,
    ...parsed.data,
  });
  res.status(201).json({ collection });
});

knowledgeRouter.delete(
  '/collections/:id',
  requireAuth('knowledge:write'),
  requireAdmin,
  async (req, res) => {
    const colId = String(req.params.id);
    const docs = listDocumentsByCollectionAny(colId);
    for (const d of docs) {
      await deleteDocumentObject({ backend: d.storageBackend, key: d.storageKey });
    }
    await deleteCollectionFromPgVector(colId);
    const ok = deleteCollectionRecordAny(colId);
    if (!ok) {
      res.status(404).json({ error: 'Collection not found.' });
      return;
    }
    res.json({ ok: true });
  }
);

// Documents inside a collection
knowledgeRouter.get('/collections/:id/documents', requireAuth('knowledge:read'), (req, res) => {
  const col = getCollectionByIdAny(String(req.params.id));
  if (!col) {
    res.status(404).json({ error: 'Collection not found.' });
    return;
  }
  const documents = listDocumentsByCollectionAny(col.id);
  res.json({ documents });
});

knowledgeRouter.post(
  '/collections/:id/documents/upload',
  requireAuth('knowledge:write'),
  upload.single('file'),
  async (req, res) => {
    const col = getCollectionByIdAny(String(req.params.id));
    if (!col) {
      res.status(404).json({ error: 'Collection not found.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a file.' });
      return;
    }

    const rawText = req.file.buffer.toString('utf8');
    if (!rawText.trim()) {
      res.status(400).json({ error: 'Uploaded file contains no readable text content.' });
      return;
    }

    try {
      // 1. Archive raw file object in S3 Object Storage (or local fallback)
      const stored = await storeDocumentObject({
        userId: req.auth!.user.id,
        collectionId: col.id,
        filename: req.file.originalname || 'upload.txt',
        mimeType: req.file.mimetype || 'text/plain',
        buffer: req.file.buffer,
      });

      // 2. Context-preserving heading-aware chunking
      const rawChunks = chunkText(rawText, col.chunkSize, col.chunkOverlap);

      // 3. Immediate 768-dim vector embedding generation
      const embeddings = await generateGeminiEmbeddings(rawChunks.map((c) => c.content));

      // 4. Persist document metadata & chunks
      const document = createDocumentWithChunks({
        collectionId: col.id,
        userId: req.auth!.user.id,
        filename: req.file.originalname || 'upload.txt',
        mimeType: req.file.mimetype || 'text/plain',
        sizeBytes: req.file.size,
        storageBackend: stored.backend,
        storageKey: stored.key,
        chunks: rawChunks.map((c, i) => ({ ...c, embedding: embeddings[i] ?? null })),
      });

      // 5. Immediately index 768-dim vectors + full-text tsvector in PostgreSQL pgvector (HNSW + GIN)
      const persistedChunks = listChunksByDocumentAny(document.id);
      await upsertDocumentChunksToPgVector({
        documentId: document.id,
        documentName: document.filename,
        collectionId: col.id,
        collectionName: col.name,
        chunks: persistedChunks.map((pc, idx) => ({
          id: pc.id,
          chunkIndex: pc.chunkIndex,
          content: pc.content,
          tokenEstimate: pc.tokenEstimate,
          embedding: pc.embedding,
          headingContext: rawChunks[idx]?.headingContext,
        })),
      });

      res.status(201).json({ document });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to store and index document.',
      });
    }
  }
);

knowledgeRouter.post(
  '/collections/:id/documents/text',
  requireAuth('knowledge:write'),
  async (req, res) => {
    const col = getCollectionByIdAny(String(req.params.id));
    if (!col) {
      res.status(404).json({ error: 'Collection not found.' });
      return;
    }

    const parsed = createTextDocSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid document input.' });
      return;
    }

    try {
      // 1. Archive raw file object in S3 Object Storage (or local fallback)
      const buffer = Buffer.from(parsed.data.content, 'utf8');
      const stored = await storeDocumentObject({
        userId: req.auth!.user.id,
        collectionId: col.id,
        filename: parsed.data.filename,
        mimeType: parsed.data.mimeType,
        buffer,
      });

      // 2. Context-preserving heading-aware chunking
      const rawChunks = chunkText(parsed.data.content, col.chunkSize, col.chunkOverlap);

      // 3. Immediate 768-dim vector embedding generation
      const embeddings = await generateGeminiEmbeddings(rawChunks.map((c) => c.content));

      // 4. Persist document metadata & chunks
      const document = createDocumentWithChunks({
        collectionId: col.id,
        userId: req.auth!.user.id,
        filename: parsed.data.filename,
        mimeType: parsed.data.mimeType,
        sizeBytes: buffer.length,
        storageBackend: stored.backend,
        storageKey: stored.key,
        chunks: rawChunks.map((c, i) => ({ ...c, embedding: embeddings[i] ?? null })),
      });

      // 5. Immediately index 768-dim vectors + full-text tsvector in PostgreSQL pgvector (HNSW + GIN)
      const persistedChunks = listChunksByDocumentAny(document.id);
      await upsertDocumentChunksToPgVector({
        documentId: document.id,
        documentName: document.filename,
        collectionId: col.id,
        collectionName: col.name,
        chunks: persistedChunks.map((pc, idx) => ({
          id: pc.id,
          chunkIndex: pc.chunkIndex,
          content: pc.content,
          tokenEstimate: pc.tokenEstimate,
          embedding: pc.embedding,
          headingContext: rawChunks[idx]?.headingContext,
        })),
      });

      res.status(201).json({ document });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to store and index document.',
      });
    }
  }
);

knowledgeRouter.get('/documents/:docId/chunks', requireAuth('knowledge:read'), (req, res) => {
  const doc = getDocumentByIdAny(String(req.params.docId));
  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  const chunks = listChunksByDocumentAny(doc.id).map((c) => ({
    id: c.id,
    chunkIndex: c.chunkIndex,
    content: c.content,
    tokenEstimate: c.tokenEstimate,
    hasEmbedding: Boolean(c.embedding && c.embedding.length > 0),
  }));
  res.json({ document: doc, chunks });
});

knowledgeRouter.get(
  '/documents/:docId/download',
  requireAuth('knowledge:read'),
  async (req, res) => {
    const doc = getDocumentByIdAny(String(req.params.docId));
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    try {
      const data = await readDocumentObject({ backend: doc.storageBackend, key: doc.storageKey });
      if (data.presignedUrl) {
        res.json({ presignedUrl: data.presignedUrl, filename: doc.filename });
        return;
      }
      res.setHeader('Content-Type', doc.mimeType || 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${doc.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}"`
      );
      res.send(data.buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read object.' });
    }
  }
);

knowledgeRouter.delete(
  '/documents/:docId',
  requireAuth('knowledge:write'),
  requireAdmin,
  async (req, res) => {
    const deleted = deleteDocumentRecordAny(String(req.params.docId));
    if (!deleted) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    await Promise.all([
      deleteDocumentObject({ backend: deleted.storageBackend, key: deleted.storageKey }),
      deleteDocumentFromPgVector(deleted.id),
    ]);
    res.json({ ok: true });
  }
);

// Interactive Hybrid Vector + BM25 RAG Search Playground
knowledgeRouter.post('/search', requireAuth('knowledge:read'), async (req, res) => {
  const parsed = ragSearchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid search query.' });
    return;
  }

  const [queryEmbedding] = await generateGeminiEmbeddings([parsed.data.query]);
  const hybrid = await searchKnowledgeHybrid({
    query: parsed.data.query,
    queryEmbedding,
    collectionIds: parsed.data.collectionIds,
    topK: parsed.data.topK,
  });

  res.json({
    query: parsed.data.query,
    totalIndexedChunks: hybrid.totalIndexedChunks,
    vectorEngine: hybrid.vectorEngine,
    latencyMs: hybrid.latencyMs,
    matches: hybrid.matches.map((m) => ({
      chunkId: m.id,
      documentId: m.documentId,
      documentName: m.documentName,
      collectionId: m.collectionId,
      collectionName: m.collectionName,
      chunkIndex: m.chunkIndex,
      score: m.score,
      lexicalScore: m.lexicalScore,
      semanticScore: m.semanticScore,
      excerpt: m.content,
    })),
  });
});

// Storage Configuration (S3 Object Archive + PostgreSQL pgvector Vector Store)
knowledgeRouter.get('/storage', requireAuth(), (_req, res) => {
  res.json({
    storage: getPublicStorageSettings(),
    pgvector: getPublicPgVectorSettings(),
  });
});

knowledgeRouter.put('/storage', requireAuth(), requireAdmin, (req, res) => {
  const parsed = s3ConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid storage settings.' });
    return;
  }
  const storage = updateS3Settings(parsed.data);
  res.json({ storage, pgvector: getPublicPgVectorSettings() });
});

knowledgeRouter.post('/storage/test', requireAuth(), requireAdmin, async (_req, res) => {
  const result = await testS3Connection();
  res.json(result);
});

// PostgreSQL pgvector Configuration & Live Sync Endpoints
knowledgeRouter.get('/pgvector', requireAuth(), (_req, res) => {
  res.json({ pgvector: getPublicPgVectorSettings() });
});

knowledgeRouter.put('/pgvector', requireAuth(), requireAdmin, async (req, res) => {
  const parsed = pgVectorConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res
      .status(400)
      .json({ error: parsed.error.issues[0]?.message || 'Invalid PostgreSQL pgvector settings.' });
    return;
  }
  const pgvector = await updatePgVectorSettings(parsed.data);
  res.json({ pgvector });
});

knowledgeRouter.post('/pgvector/test', requireAuth(), requireAdmin, async (_req, res) => {
  const result = await testPgVectorConnection();
  res.json(result);
});

knowledgeRouter.post('/pgvector/sync', requireAuth(), requireAdmin, async (_req, res) => {
  const result = await syncAllLocalChunksToPgVector();
  res.json({ ...result, pgvector: getPublicPgVectorSettings() });
});
