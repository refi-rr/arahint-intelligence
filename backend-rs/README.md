# Arahint Intelligence — Rust Forge + PostgreSQL/pgvector Backend (`backend-rs`)

Drop-in, low-RAM Rust backend replacement for `arahint-backend` designed to run alongside the existing React 19 `arahint-frontend` container (port 8120) and host PostgreSQL (`pgvector`) + S3/MinIO.

## Included Phases (0 → 3 Complete)

- **Phase 0 (Foundation & Data Migration):**
  - `migrations/0001_initial_schema.sql`: Complete 24-table PostgreSQL + `pgvector` HNSW + GIN `tsvector` schema.
  - `scripts/migrate_sqlite_to_postgres.py`: Idempotent `ON CONFLICT DO NOTHING` migrator from `/app/data/opendeck.db` to PostgreSQL.
  - `forge.toml`: Rust Forge (`forgelib = "1"`) PostgreSQL primitives configuration.
  - `.github/workflows/rust-backend-ci.yml`: Compiles, unit-tests, scans, and pushes pre-built Docker image to GHCR (so your VPS never runs `cargo build`).
- **Phase 1 (Core, Auth, Governance, Observability & AI Gateway):**
  - Node-compatible `scrypt` password verification, HS256 JWT + `HttpOnly` cookie sessions, `odk_*` Personal Access Tokens, Multi-tenant Admin API, configurable Non-Admin Menu ACL, Model ACL.
  - Multi-provider AI Gateway (Gemini, OpenAI-compatible, Anthropic, Ollama), OpenAI `/api/v1/chat/completions`, multimodal attachments, and decoupled persistent Tokio background `chat_jobs` with live SSE streaming.
  - AI Governance (Kill Switch, Token Limits, Guardrails, PII Masking) + Prometheus `/metrics` & Audit Logs.
- **Phase 2 (Automation Studio & Hybrid `pgvector` RAG):**
  - Strictly per-user isolated Workflows (`/api/workflows` with fast `?summary=1` SQL queries), DAG execution engine, Webhook triggers (`/api/webhooks/:slug`), and background Tokio cron scheduler.
  - Native PostgreSQL `pgvector` HNSW cosine similarity + `tsvector` GIN hybrid semantic search (`/api/knowledge/*`).
- **Phase 3 (OpenWebUI Python 3 Tools/Functions & All 11 Native Rust Data Connectors):**
  - Ephemeral `python3` subprocess runner for `class Tools:`, `Filter`, `Pipe`, `Action`, Valves, and AST introspection (0 MB Python RAM when idle).
  - All 11 Read-Only Rust Connectors (`postgres`, `mysql`, `sqlite`, `clickhouse`, `mongodb`, `redis`, `elasticsearch`, `graphql`, `prometheus`, `s3_datalake`, `rest_api`) with airtight Read-Only SQL & SSRF guards.

## Production Cutover Runbook (VPS)

1. **Migrate existing SQLite data to Host PostgreSQL** (one-time, idempotent):
   ```bash
   export DATABASE_URL="postgres://${PG_USER}:${PG_PASSWORD}@127.0.0.1:5432/${PG_DATABASE}"
   psql "$DATABASE_URL" -f backend-rs/migrations/0001_initial_schema.sql
   python3 backend-rs/scripts/migrate_sqlite_to_postgres.py --sqlite /var/lib/docker/volumes/arahint-intelligence_arahint_data/_data/opendeck.db
   ```
2. **Pull pre-built GHCR Rust image and start stack** (no build on VPS):
   ```bash
   export BACKEND_IMAGE="ghcr.io/refi-rr/arahint-intelligence-backend-rs:latest"
   docker compose -f docker-compose.rust.yml pull arahint-backend
   docker compose -f docker-compose.rust.yml up -d --wait
   ```
3. **Verify health & RAM savings:**
   ```bash
   curl -fsS http://127.0.0.1:3000/api/health
   docker stats --no-stream arahint-backend arahint-frontend
   ```
