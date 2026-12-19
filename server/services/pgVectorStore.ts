import pg from 'pg';
import { config } from '../config.ts';
import {
  getAppSetting,
  getCollectionByIdAny,
  getSearchableChunks,
  setAppSetting,
} from '../db/database.ts';
import {
  deduplicateAndBudgetChunks,
  estimateTokens,
  rankChunks,
  type ScoredChunk,
} from '../lib/ragEngine.ts';
import { computeDeterministicEmbedding768, EMBEDDING_DIMENSION } from './gemini.ts';

const { Pool } = pg;

export interface StoredPgVectorConfig {
  enabled: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
}

export interface PublicPgVectorSettings {
  activeBackend: 'pgvector' | 'embedded-hybrid';
  enabled: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  ssl: boolean;
  configured: boolean;
  pgvectorExtensionReady: boolean;
  indexedVectorCount: number;
  embeddingDimension: number;
  indexType: string;
}

const PGVECTOR_SETTING_KEY = 'storage_pgvector_config';

let activePool: pg.Pool | null = null;
let activePoolSignature = '';
let schemaInitialized = false;
let lastPgVectorReady = false;
let lastIndexedCount = 0;
let pgFailureCooldownUntil = 0;
const PG_FAILURE_COOLDOWN_MS = 60_000;

export function getEffectivePgVectorConfig(): StoredPgVectorConfig {
  const saved = getAppSetting<StoredPgVectorConfig>(PGVECTOR_SETTING_KEY);
  if (saved && saved.host) {
    return saved;
  }
  const envConfigured = Boolean(config.postgres.host && config.postgres.password);
  return {
    enabled: envConfigured,
    host: config.postgres.host || 'host.docker.internal',
    port: config.postgres.port || 5432,
    database: config.postgres.database || 'arahint',
    user: config.postgres.user || 'arahint',
    password: config.postgres.password || '',
    ssl: config.postgres.ssl,
  };
}

function getPool(cfg: StoredPgVectorConfig): pg.Pool {
  const sig = `${cfg.host}:${cfg.port}/${cfg.database}:${cfg.user}:${cfg.ssl}`;
  if (activePool && activePoolSignature === sig) {
    return activePool;
  }
  if (activePool) {
    void activePool.end().catch(() => {});
  }
  activePool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    ssl: cfg.ssl ? { rejectUnauthorized: false } : false,
    max: 10,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 1500,
  });
  activePoolSignature = sig;
  schemaInitialized = false;
  pgFailureCooldownUntil = 0;
  return activePool;
}

function toVectorLiteral(vec: number[]): string {
  const normalized =
    vec.length === EMBEDDING_DIMENSION
      ? vec
      : computeDeterministicEmbedding768(vec.slice(0, 32).join(' '));
  return `[${normalized.map((v) => (Number.isFinite(v) ? Number(v.toFixed(6)) : 0)).join(',')}]`;
}

export async function ensurePgVectorSchema(options?: { forceRecheck?: boolean }): Promise<boolean> {
  const cfg = getEffectivePgVectorConfig();
  if (!cfg.enabled || !cfg.host || !cfg.user) {
    lastPgVectorReady = false;
    return false;
  }

  const sig = `${cfg.host}:${cfg.port}/${cfg.database}:${cfg.user}:${cfg.ssl}`;
  if (!options?.forceRecheck) {
    if (schemaInitialized && lastPgVectorReady && activePool && activePoolSignature === sig) {
      return true;
    }
    if (Date.now() < pgFailureCooldownUntil && activePoolSignature === sig) {
      return false;
    }
  }

  try {
    const pool = getPool(cfg);
    if (!schemaInitialized) {
      await pool.query('CREATE EXTENSION IF NOT EXISTS vector;');
      await pool.query(`
        CREATE TABLE IF NOT EXISTS arahint_knowledge_vectors (
          chunk_id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          collection_id TEXT NOT NULL,
          document_name TEXT NOT NULL,
          collection_name TEXT NOT NULL,
          chunk_index INTEGER NOT NULL,
          heading_context TEXT,
          content TEXT NOT NULL,
          token_estimate INTEGER NOT NULL DEFAULT 0,
          embedding vector(${EMBEDDING_DIMENSION}) NOT NULL,
          search_tsv tsvector GENERATED ALWAYS AS (
            to_tsvector('simple', coalesce(document_name, '') || ' ' || coalesce(content, ''))
          ) STORED,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_arahint_vec_collection
          ON arahint_knowledge_vectors (collection_id);
        CREATE INDEX IF NOT EXISTS idx_arahint_vec_document
          ON arahint_knowledge_vectors (document_id);
        CREATE INDEX IF NOT EXISTS idx_arahint_vec_tsv
          ON arahint_knowledge_vectors USING GIN (search_tsv);
        CREATE INDEX IF NOT EXISTS idx_arahint_vec_hnsw
          ON arahint_knowledge_vectors USING hnsw (embedding vector_cosine_ops);
      `);
      schemaInitialized = true;
    }

    const countRes = await pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM arahint_knowledge_vectors'
    );
    lastIndexedCount = Number(countRes.rows[0]?.cnt || 0);
    lastPgVectorReady = true;
    pgFailureCooldownUntil = 0;
    return true;
  } catch {
    lastPgVectorReady = false;
    pgFailureCooldownUntil = Date.now() + PG_FAILURE_COOLDOWN_MS;
    return false;
  }
}

export async function upsertDocumentChunksToPgVector(params: {
  documentId: string;
  documentName: string;
  collectionId: string;
  collectionName?: string;
  chunks: Array<{
    id: string;
    chunkIndex: number;
    content: string;
    tokenEstimate: number;
    embedding: number[] | null;
    headingContext?: string;
  }>;
}): Promise<{ syncedToPgVector: boolean; count: number }> {
  const ready = await ensurePgVectorSchema();
  if (!ready || !activePool) {
    return { syncedToPgVector: false, count: 0 };
  }

  const colName =
    params.collectionName ||
    getCollectionByIdAny(params.collectionId)?.name ||
    'Knowledge Folder';

  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM arahint_knowledge_vectors WHERE document_id = $1', [
      params.documentId,
    ]);

    for (const ch of params.chunks) {
      const vec =
        ch.embedding && ch.embedding.length === EMBEDDING_DIMENSION
          ? ch.embedding
          : computeDeterministicEmbedding768(ch.content);
      await client.query(
        `INSERT INTO arahint_knowledge_vectors (
           chunk_id, document_id, collection_id, document_name, collection_name,
           chunk_index, heading_context, content, token_estimate, embedding
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector)
         ON CONFLICT (chunk_id) DO UPDATE SET
           content = EXCLUDED.content,
           token_estimate = EXCLUDED.token_estimate,
           embedding = EXCLUDED.embedding`,
        [
          ch.id,
          params.documentId,
          params.collectionId,
          params.documentName,
          colName,
          ch.chunkIndex,
          ch.headingContext || null,
          ch.content,
          ch.tokenEstimate,
          toVectorLiteral(vec),
        ]
      );
    }

    await client.query('COMMIT');
    lastIndexedCount += params.chunks.length;
    return { syncedToPgVector: true, count: params.chunks.length };
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return { syncedToPgVector: false, count: 0 };
  } finally {
    client.release();
  }
}

export async function deleteDocumentFromPgVector(documentId: string): Promise<void> {
  const ready = await ensurePgVectorSchema();
  if (!ready || !activePool) return;
  await activePool
    .query('DELETE FROM arahint_knowledge_vectors WHERE document_id = $1', [documentId])
    .catch(() => {});
}

export async function deleteCollectionFromPgVector(collectionId: string): Promise<void> {
  const ready = await ensurePgVectorSchema();
  if (!ready || !activePool) return;
  await activePool
    .query('DELETE FROM arahint_knowledge_vectors WHERE collection_id = $1', [collectionId])
    .catch(() => {});
}

export async function syncAllLocalChunksToPgVector(): Promise<{
  ok: boolean;
  syncedChunks: number;
  message: string;
}> {
  const ready = await ensurePgVectorSchema();
  if (!ready || !activePool) {
    return {
      ok: false,
      syncedChunks: 0,
      message:
        'Host PostgreSQL pgvector is not reachable yet. Verify PG_HOST (e.g. host.docker.internal or 127.0.0.1) and credentials.',
    };
  }

  const allChunks = getSearchableChunks();
  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    for (const ch of allChunks) {
      const vec =
        ch.embedding && ch.embedding.length === EMBEDDING_DIMENSION
          ? ch.embedding
          : computeDeterministicEmbedding768(ch.content);
      await client.query(
        `INSERT INTO arahint_knowledge_vectors (
           chunk_id, document_id, collection_id, document_name, collection_name,
           chunk_index, content, token_estimate, embedding
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::vector)
         ON CONFLICT (chunk_id) DO UPDATE SET
           document_name = EXCLUDED.document_name,
           collection_name = EXCLUDED.collection_name,
           content = EXCLUDED.content,
           token_estimate = EXCLUDED.token_estimate,
           embedding = EXCLUDED.embedding`,
        [
          ch.id,
          ch.documentId,
          ch.collectionId,
          ch.documentName,
          ch.collectionName,
          ch.chunkIndex,
          ch.content,
          estimateTokens(ch.content),
          toVectorLiteral(vec),
        ]
      );
    }
    await client.query('COMMIT');
    const countRes = await activePool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM arahint_knowledge_vectors'
    );
    lastIndexedCount = Number(countRes.rows[0]?.cnt || allChunks.length);
    return {
      ok: true,
      syncedChunks: allChunks.length,
      message: `Synchronized ${allChunks.length} document chunks into PostgreSQL pgvector (HNSW + GIN indexed).`,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return {
      ok: false,
      syncedChunks: 0,
      message: err instanceof Error ? err.message : 'Failed to synchronize chunks to pgvector.',
    };
  } finally {
    client.release();
  }
}

/**
 * Low-latency Hybrid Search:
 * - When PostgreSQL pgvector is active, runs an HNSW cosine similarity + GIN tsvector query
 *   directly in Postgres, then applies strict relevance cutoff, MMR deduplication, and token budgeting.
 * - When PostgreSQL is offline (e.g. local preview or single-process host), transparently falls
 *   back to the embedded Hybrid RRF + Vector + BM25 engine.
 */
export async function searchKnowledgeHybrid(params: {
  query: string;
  queryEmbedding: number[] | null;
  collectionIds?: string[];
  topK?: number;
  maxContextTokens?: number;
}): Promise<{
  matches: ScoredChunk[];
  totalIndexedChunks: number;
  vectorEngine: 'pgvector-hnsw' | 'embedded-hybrid';
  latencyMs: number;
}> {
  const startedAt = Date.now();
  const topK = Math.max(1, params.topK ?? 5);
  const maxContextTokens = params.maxContextTokens ?? 1600;
  const queryVec =
    params.queryEmbedding && params.queryEmbedding.length === EMBEDDING_DIMENSION
      ? params.queryEmbedding
      : computeDeterministicEmbedding768(params.query);

  const pgReady = await ensurePgVectorSchema();
  if (pgReady && activePool) {
    try {
      const vecLiteral = toVectorLiteral(queryVec);
      const hasColFilter = Boolean(params.collectionIds && params.collectionIds.length > 0);
      const candidateLimit = Math.max(16, topK * 4);

      const sql = hasColFilter
        ? `SELECT
             chunk_id,
             document_id,
             collection_id,
             document_name,
             collection_name,
             chunk_index,
             content,
             GREATEST(0, 1 - (embedding <=> $1::vector)) AS semantic_score,
             ts_rank_cd(search_tsv, plainto_tsquery('simple', $2)) AS raw_lexical
           FROM arahint_knowledge_vectors
           WHERE collection_id = ANY($3::text[])
           ORDER BY embedding <=> $1::vector ASC
           LIMIT $4`
        : `SELECT
             chunk_id,
             document_id,
             collection_id,
             document_name,
             collection_name,
             chunk_index,
             content,
             GREATEST(0, 1 - (embedding <=> $1::vector)) AS semantic_score,
             ts_rank_cd(search_tsv, plainto_tsquery('simple', $2)) AS raw_lexical
           FROM arahint_knowledge_vectors
           ORDER BY embedding <=> $1::vector ASC
           LIMIT $3`;

      const queryArgs = hasColFilter
        ? [vecLiteral, params.query, params.collectionIds, candidateLimit]
        : [vecLiteral, params.query, candidateLimit];

      const res = await activePool.query<{
        chunk_id: string;
        document_id: string;
        collection_id: string;
        document_name: string;
        collection_name: string;
        chunk_index: number;
        content: string;
        semantic_score: number;
        raw_lexical: number;
      }>(sql, queryArgs);

      if (res.rows.length > 0) {
        const maxLex = Math.max(...res.rows.map((r) => Number(r.raw_lexical || 0)), 0);
        const candidates: ScoredChunk[] = res.rows
          .map((r) => {
            const sem = Math.max(0, Math.min(1, Number(r.semantic_score || 0)));
            const lex = maxLex > 0 ? Number(r.raw_lexical || 0) / maxLex : 0;
            const score = 0.68 * sem + 0.32 * lex;
            return {
              id: r.chunk_id,
              documentId: r.document_id,
              documentName: r.document_name,
              collectionId: r.collection_id,
              collectionName: r.collection_name,
              chunkIndex: Number(r.chunk_index),
              content: r.content,
              embedding: null,
              score: Number(score.toFixed(4)),
              lexicalScore: Number(lex.toFixed(4)),
              semanticScore: Number(sem.toFixed(4)),
            };
          })
          .filter((c) => c.score >= 0.18 && (c.semanticScore >= 0.22 || c.lexicalScore >= 0.15))
          .sort((a, b) => b.score - a.score);

        const matches = deduplicateAndBudgetChunks(candidates, {
          topK,
          maxContextTokens,
        });

        return {
          matches,
          totalIndexedChunks: lastIndexedCount || res.rows.length,
          vectorEngine: 'pgvector-hnsw',
          latencyMs: Date.now() - startedAt,
        };
      }
    } catch {
      // Fall back to embedded hybrid engine if Postgres query fails
    }
  }

  const localChunks = getSearchableChunks(params.collectionIds);
  const matches = rankChunks(params.query, localChunks, queryVec, {
    topK,
    maxContextTokens,
  });

  return {
    matches,
    totalIndexedChunks: localChunks.length,
    vectorEngine: 'embedded-hybrid',
    latencyMs: Date.now() - startedAt,
  };
}

export function getPublicPgVectorSettings(): PublicPgVectorSettings {
  const cfg = getEffectivePgVectorConfig();
  const configured = Boolean(cfg.host && cfg.database && cfg.user && cfg.password);
  const localChunksCount = getSearchableChunks().length;
  return {
    activeBackend: cfg.enabled && lastPgVectorReady ? 'pgvector' : 'embedded-hybrid',
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    ssl: cfg.ssl,
    configured,
    pgvectorExtensionReady: lastPgVectorReady,
    indexedVectorCount: lastPgVectorReady ? lastIndexedCount : localChunksCount,
    embeddingDimension: EMBEDDING_DIMENSION,
    indexType: 'HNSW (vector_cosine_ops) + GIN (tsvector)',
  };
}

export async function updatePgVectorSettings(
  patch: Partial<StoredPgVectorConfig>
): Promise<PublicPgVectorSettings> {
  const current = getEffectivePgVectorConfig();
  const next: StoredPgVectorConfig = {
    enabled: patch.enabled ?? current.enabled,
    host: patch.host !== undefined ? patch.host.trim() || 'host.docker.internal' : current.host,
    port: patch.port !== undefined ? Number(patch.port) || 5432 : current.port,
    database:
      patch.database !== undefined ? patch.database.trim() || 'arahint' : current.database,
    user: patch.user !== undefined ? patch.user.trim() || 'arahint' : current.user,
    password:
      patch.password !== undefined && patch.password.trim() !== ''
        ? patch.password.trim()
        : current.password,
    ssl: patch.ssl ?? current.ssl,
  };
  setAppSetting(PGVECTOR_SETTING_KEY, next);
  if (next.enabled) {
    const ready = await ensurePgVectorSchema();
    if (ready) {
      await syncAllLocalChunksToPgVector();
    }
  } else {
    lastPgVectorReady = false;
  }
  return getPublicPgVectorSettings();
}

export async function testPgVectorConnection(): Promise<{
  ok: boolean;
  message: string;
  pgvectorStatus: PublicPgVectorSettings;
}> {
  const cfg = getEffectivePgVectorConfig();
  if (!cfg.host || !cfg.database || !cfg.user) {
    return {
      ok: false,
      message: 'PostgreSQL host, database name, and user are required.',
      pgvectorStatus: getPublicPgVectorSettings(),
    };
  }

  try {
    const pool = getPool(cfg);
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector;');
    const verRes = await pool.query<{ version: string; extversion: string }>(
      `SELECT version() AS version,
              (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS extversion`
    );
    pgFailureCooldownUntil = 0;
    await ensurePgVectorSchema({ forceRecheck: true });
    const row = verRes.rows[0];
    return {
      ok: true,
      message: `Connected to PostgreSQL (${cfg.host}:${cfg.port}/${cfg.database}) · pgvector v${row?.extversion || 'enabled'} · HNSW + GIN indexes active.`,
      pgvectorStatus: getPublicPgVectorSettings(),
    };
  } catch (err) {
    lastPgVectorReady = false;
    return {
      ok: false,
      message:
        err instanceof Error
          ? `Unable to reach PostgreSQL (${cfg.host}:${cfg.port}): ${err.message}`
          : 'Unable to reach PostgreSQL pgvector instance.',
      pgvectorStatus: getPublicPgVectorSettings(),
    };
  }
}
