-- Arahint Intelligence (AI) — PostgreSQL 16 + pgvector Initialization
CREATE EXTENSION IF NOT EXISTS vector;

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
  embedding vector(768) NOT NULL,
  search_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(document_name, '') || ' ' || coalesce(content, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_arahint_vec_collection
  ON arahint_knowledge_vectors (collection_id);

CREATE INDEX IF NOT EXISTS idx_arahint_vec_document
  ON arahint_knowledge_vectors (document_id);

CREATE INDEX IF NOT EXISTS idx_arahint_vec_tsv
  ON arahint_knowledge_vectors USING GIN (search_tsv);

CREATE INDEX IF NOT EXISTS idx_arahint_vec_hnsw
  ON arahint_knowledge_vectors USING hnsw (embedding vector_cosine_ops);
