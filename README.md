# Arahint Intelligence (AI)

**Intelligence, directed. Think deeper. Automate everything.**

Arahint Intelligence is a self-hosted enterprise AI workspace, multi-provider LLM gateway, visual workflow orchestrator, hybrid RAG knowledge platform, and OpenWebUI-compatible Python tool/function runtime built with React 19, Vite, Tailwind CSS v4, TypeScript, and Node.js (`Express` + `node:sqlite`).

---

## Core Capabilities

### 1. Multimodal Chat & Attachments
- **Image & Document Uploads**: Attach images (`PNG`, `JPEG`, `WEBP`, `GIF`) and files (`PDF`, `DOCX`, `XLSX`, `CSV`, `TSV`, `JSON`, `TXT`, `MD`, `YAML`, source code, `SVG`) directly in the chat composer via the **Attach** button, drag-and-drop, or clipboard paste (`Ctrl+V` / `Cmd+V`).
- **Server-Side Extraction & Preview**: Uploaded images are forwarded natively as multimodal vision parts to Gemini, OpenAI-compatible, Ollama, and Anthropic providers. Document text is extracted cleanly on the server, inspected by PII masking and input guardrails, and rendered inside message cards with clickable image lightboxes.
- **Model Profiles & Reply Settings**: Switch assigned model presets or adjust per-reply parameters (`system prompt`, `temperature`, `top_p`, `max_tokens`) without cluttering the composer with manual tool/knowledge pickers.

### 2. Background AI Processing (Resilient Across Close/Reload)
- **Detached Background Jobs (`chat_jobs`)**: AI inference runs in an active server-side job manager decoupled from the browser's HTTP/SSE socket. Closing the app, refreshing the browser, or switching to another conversation never cancels an active completion.
- **Automatic Re-Attachment**: Re-opening a running conversation automatically replays the partial reasoning, tool calls, citations, and streamed tokens, then continues live SSE updates until finished.
- **Explicit Cancellation & Live Indicator**: Conversations running in the background display a live activity spinner in the sidebar and a **Stop** control in the composer to abort execution on demand.

### 3. Multi-Provider AI Gateway & Auto Model Discovery
- **Supported Providers**: Built-in Gemini SDK, Gemini API, OpenAI-compatible endpoints (OpenAI, vLLM, Groq, OpenRouter, Together, LiteLLM), Ollama, and Anthropic.
- **Automatic Model Discovery**: Discover available models directly from configured providers when adding AI connections, then configure governed Model Profiles with bound knowledge bases, tools, filters, and per-user access controls.
- **OpenWebUI-Compatible Endpoints**: Exposes `/api/v1/models`, `/api/chat/completions`, `/api/v1/admin/*`, and `/api/openapi.json` for external OpenWebUI clients and API integrations.

### 4. OpenWebUI Python Tools & Functions Runtime
- **Python `Tools` Compatibility**: Author or import OpenWebUI `.py` / `.json` toolpacks (supporting `class Tools`, `Valves`, `pydantic`, `typing`, `async def`, `requests`/`httpx` compatibility shims, `dnspython`, `pandas`, `numpy`, `scipy`, `bs4`, `lxml`, `plotly`, `openpyxl`, `cryptography`, and `__user__`/`__event_emitter__` bindings).
- **Python Functions**: Execute OpenWebUI-style `Filter` (`inlet`/`outlet`), `Pipe` (custom model pipelines), and `Action` scripts, plus Webhook tools and built-in Workspace RAG/Data tools.

### 5. Knowledge Base & Hybrid RAG
- **Collections & Multi-Format Ingestion**: Organize documents into workspace Knowledge Collections with chunking, contextual metadata, and source citations.
- **Vector + Full-Text Search**: Runs **PostgreSQL `pgvector`** (HNSW + GIN full-text Reciprocal Rank Fusion) when connected, with automatic embedded **SQLite hybrid fallback** when running standalone.
- **Object Storage**: Supports **S3-compatible object storage** (MinIO, Cloudflare R2, AWS S3) with automatic local disk fallback under `DATA_DIR/uploads`.

### 6. Connected Data Sources & Visual Automation
- **Read-Only Data Connectors**: Connect PostgreSQL, MySQL, SQLite, ClickHouse, MongoDB, Redis, Elasticsearch, GraphQL, Prometheus, S3, and REST APIs with schema discovery and natural-language query routing.
- **Workflow Builder**: Build multi-step automations on an interactive node canvas with Webhook and cron Schedule triggers, AI Agent nodes, Python Code steps, HTTP requests, conditional branches, and messaging integrations (Telegram, Slack, Discord, GitHub, Jira, S3).

### 7. Enterprise Governance, Safety & Observability
- **First-Run Admin Bootstrap & RBAC**: Secure initial admin account creation on the first visit, followed by role-based access (`admin`, `manager`, `user`), workspace tenants, and per-user Model ACLs.
- **Guardrails & Compliance**: Input/output prompt guardrails, automatic PII masking, daily/monthly token quotas, emergency AI kill switch, and scoped Personal Access Tokens (`PAT`).
- **Observability**: Usage & audit logs with JSONL/CSV export plus an authenticated `/metrics` Prometheus exposition endpoint.

---

## Architecture Overview

```text
├── server.ts                       # Express + Vite (dev) / API-only (production) entry point
├── server/
│   ├── db/                         # SQLite schema & queries (opendeck.sqlite)
│   ├── lib/                        # Attachment parser, chat job manager, PII, guardrails, RAG helpers
│   ├── routes/                     # Auth, chats, completions/jobs, models, providers, tools, workflows, metrics
│   └── services/                   # Multi-provider LLM runner, Python OpenWebUI sandbox, pgvector, S3, connectors
├── src/
│   ├── components/                 # ChatWorkspace, Sidebar, Automation, Knowledge, Tools, Admin & Governance panels
│   ├── services/api.ts             # Typed API + SSE reconnect/background stream client
│   └── types/index.ts              # Shared domain & attachment/job interfaces
├── deploy/
│   ├── frontend-host-server.ts     # Standalone host SPA proxy server
│   ├── init-pgvector.sql           # PostgreSQL pgvector initialization script
│   └── nginx-frontend.conf         # Nginx SPA + SSE proxy configuration (client_max_body_size 20M)
├── Dockerfile.backend              # Node 22 + Python 3 scientific/OpenWebUI runtime image
├── Dockerfile.frontend             # Static frontend + Nginx reverse proxy image
└── docker-compose.yml              # Container orchestration with custom DNS & host-gateway support
```

---

## Quick Start

### 1. Local Development (Single Process)

Requires **Node.js 22+** and **Python 3** (for Python tools and `.docx`/`.xlsx` parsing).

```bash
cp .env.example .env
npm install
npm run dev
```

Open **`http://localhost:3000`**. On a fresh database, the sign-in screen prompts you to create the initial **Admin** account.

---

### 2. Docker Compose (Separated Frontend + Backend + Custom DNS)

`docker-compose.yml` builds two containers (`arahint-frontend` on port `8120` and `arahint-backend` on port `3000`), configures custom DNS (`1.1.1.1` / `8.8.8.8` by default) so Python/API tools resolve external domains reliably, and maps `host.docker.internal` to connect directly to PostgreSQL (`pgvector`) or S3 running on the host server.

```bash
cp .env.example .env
# Edit .env with AUTH_SECRET, GEMINI_API_KEY, PG_*, S3_*, and optional CUSTOM_DNS_* values
docker compose up -d --build
```

- Web UI: **`http://localhost:8120`** (served via Nginx with SSE buffering disabled and 20 MB upload support)
- Backend API: **`http://localhost:3000`**
- Persistent data volume: `arahint_data` mounted at `/app/data`

If you use host PostgreSQL with `pgvector`, initialize the database schema helper using:

```bash
psql -U arahint -d arahint -f deploy/init-pgvector.sql
```

---

### 3. Direct Host Production (Without Docker)

```bash
npm install
npm run build

# Terminal 1: API backend on port 3000
npm run start:backend

# Terminal 2: Static frontend + reverse proxy on port 8120
npm run start:frontend
```

---

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` / `BACKEND_PORT` | `3000` | Backend Express API port |
| `FRONTEND_PORT` | `8120` | Frontend Nginx / host server port |
| `APP_URL` / `CORS_ORIGIN` | `http://localhost:8120` | Public UI URL and allowed CORS origin |
| `DATA_DIR` | `./data` (`/app/data` in Docker) | SQLite database and local upload storage path |
| `AUTH_SECRET` | _(random/generated if unset)_ | HMAC signing secret for auth sessions and PATs |
| `GEMINI_API_KEY` | `""` | Server-side Gemini API key for Built-in Gemini & embeddings |
| `PG_HOST`, `PG_PORT`, `PG_DATABASE`, `PG_USER`, `PG_PASSWORD`, `PG_SSL` | `host.docker.internal:5432` | Optional host PostgreSQL + `pgvector` connection |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | `http://host.docker.internal:9000` | Optional S3/MinIO object storage for documents |
| `PROMETHEUS_SCRAPE_TOKEN` | `""` | Optional Bearer token protecting `/metrics` |
| `CUSTOM_DNS_PRIMARY` / `CUSTOM_DNS_SECONDARY` | `1.1.1.1` / `8.8.8.8` | Custom container DNS servers in `docker-compose.yml` |

---

## Useful Commands

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start full-stack dev server (`server.ts` + Vite middleware on port `3000`) |
| `npm run build` | Build production frontend assets into `dist/` |
| `npm run lint` | TypeScript type check (`tsc --noEmit`) |
| `npx tsx --test server/lib/*.test.ts` | Run unit tests for attachments, background chat jobs, guardrails, PII, and workflows |
| `npm run start:backend` | Run production API-only backend (`PORT=3000`) |
| `npm run start:frontend` | Run standalone host static + proxy server (`FRONTEND_PORT=8120`) |
