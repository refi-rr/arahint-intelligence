import React, { useState } from 'react';
import { Check, Copy, Database, HardDrive, Layers, Server } from 'lucide-react';

export const DeploymentManager: React.FC = () => {
  const [mode, setMode] = useState<'docker' | 'host'>('docker');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyCommand = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const dockerQuickStart = `# 1. Copy example settings and fill in your Host PostgreSQL & Host S3 credentials
cp .env.example .env

# 2. (Optional) Initialize pgvector extension & HNSW index on your existing Host PostgreSQL
psql -h 127.0.0.1 -U arahint -d arahint -f deploy/init-pgvector.sql

# 3. Build & launch separated Frontend (8120) and Backend (3000) containers
#    Backend connects directly to Host Postgres & Host S3 via host.docker.internal
docker compose up -d --build`;

  const dockerComposePreview = `services:
  arahint-backend:
    build:
      context: .
      dockerfile: Dockerfile.backend
    container_name: arahint-backend
    restart: unless-stopped
    extra_hosts:
      - "host.docker.internal:host-gateway"
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - PORT=3000
      - API_ONLY=true
      # Connect to PostgreSQL (pgvector) already running on Host Server
      - PG_HOST=\${PG_HOST:-host.docker.internal}
      - PG_PORT=\${PG_PORT:-5432}
      - PG_DATABASE=\${PG_DATABASE:-arahint}
      - PG_USER=\${PG_USER:-arahint}
      - PG_PASSWORD=\${PG_PASSWORD:-}
      # Connect to S3 already running on Host Server
      - S3_ENDPOINT=\${S3_ENDPOINT:-http://host.docker.internal:9000}
      - S3_BUCKET=\${S3_BUCKET:-arahint-knowledge}
      - S3_ACCESS_KEY_ID=\${S3_ACCESS_KEY_ID:-}
      - S3_SECRET_ACCESS_KEY=\${S3_SECRET_ACCESS_KEY:-}

  arahint-frontend:
    build:
      context: .
      dockerfile: Dockerfile.frontend
    container_name: arahint-frontend
    restart: unless-stopped
    depends_on:
      arahint-backend:
        condition: service_healthy
    ports:
      - "8120:8120"
    environment:
      - BACKEND_UPSTREAM=http://arahint-backend:3000`;

  const hostSingleProcessCmd = `# 1. Install packages and build web interface
npm install
npm run build

# 2. Connect directly to Host PostgreSQL (127.0.0.1:5432) & Host S3 and start on port 8120
PG_HOST=127.0.0.1 PORT=8120 NODE_ENV=production npx tsx server.ts

# Or use the ready-made deployment script:
./deploy-host.sh --mode=unified --fe-port=8120`;

  const hostSplitProcessCmd = `# 1. Build web interface
npm install
npm run build

# 2. Start Backend API on port 3000 (connected to Host PG & S3) and Frontend on port 8120
PG_HOST=127.0.0.1 ./deploy-host.sh --mode=separated --be-port=3000 --fe-port=8120`;

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-950 dark:text-zinc-50">
              Server Setup &amp; Deployment
            </h1>
            <p className="text-sm text-slate-600 dark:text-zinc-400">
              Run separated Frontend (port 8120) and Backend (port 3000) in Docker Compose while connecting directly to PostgreSQL (<code className="font-mono">pgvector</code>) and S3 already available on your host server.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setMode('docker')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'docker'
                  ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Docker Compose (FE 8120 + BE 3000 → Host PG &amp; S3)</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('host')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'host'
                  ? 'bg-white dark:bg-zinc-800 text-slate-950 dark:text-zinc-50 shadow-2xs'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>Direct Server (Non-Docker)</span>
            </button>
          </div>
        </div>

        {/* Architecture Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <p className="text-xs text-slate-500 dark:text-zinc-400">Docker Container 1 · Frontend</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              :8120
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Separated Nginx web container (<code className="font-mono">arahint-frontend</code>)
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <p className="text-xs text-slate-500 dark:text-zinc-400">Docker Container 2 · Backend</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              :3000
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Node 22 API &amp; Python 3 engine (<code className="font-mono">arahint-backend</code>)
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500 dark:text-zinc-400">Host Service · PostgreSQL</p>
              <Database className="w-3.5 h-3.5 text-blue-600" />
            </div>
            <p className="font-mono text-lg font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              Host :5432
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Existing host Postgres (<code className="font-mono">pgvector</code>) via <code className="font-mono">host.docker.internal</code>
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500 dark:text-zinc-400">Host Service · S3 Storage</p>
              <HardDrive className="w-3.5 h-3.5 text-emerald-600" />
            </div>
            <p className="font-mono text-lg font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              Host S3
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Existing host S3 bucket (<code className="font-mono">arahint-knowledge</code>) via <code className="font-mono">host.docker.internal</code>
            </p>
          </div>
        </div>

        {mode === 'docker' ? (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    1. Start Frontend (8120) &amp; Backend (3000) Connected to Host Postgres &amp; Host S3
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Uses <code className="font-mono">extra_hosts: [&quot;host.docker.internal:host-gateway&quot;]</code> so the backend container talks directly to PostgreSQL and S3 already running on your host server.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCommand('docker-start', dockerQuickStart)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer shrink-0"
                >
                  {copiedId === 'docker-start' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'docker-start' ? 'Copied' : 'Copy Commands'}</span>
                </button>
              </div>
              <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 font-mono text-xs overflow-x-auto leading-relaxed">
                {dockerQuickStart}
              </pre>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    2. docker-compose.yml (2 Containers Only: Frontend 8120 + Backend 3000 → Host PG &amp; Host S3)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    PostgreSQL and S3 are not duplicated inside Docker—they are consumed directly from your host environment.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCommand('compose-yml', dockerComposePreview)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer shrink-0"
                >
                  {copiedId === 'compose-yml' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'compose-yml' ? 'Copied' : 'Copy docker-compose.yml'}</span>
                </button>
              </div>
              <pre className="rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-4 font-mono text-xs text-slate-800 dark:text-zinc-200 overflow-x-auto leading-relaxed">
                {dockerComposePreview}
              </pre>
            </section>
          </div>
        ) : (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Option A: Direct Host Server — Separated Frontend (Port 8120) &amp; Backend (Port 3000)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Runs the Backend API on port 3000 and a separate Frontend web server on port 8120 directly on your Linux or macOS machine without Docker.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCommand('host-split', hostSplitProcessCmd)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer shrink-0"
                >
                  {copiedId === 'host-split' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'host-split' ? 'Copied' : 'Copy Commands'}</span>
                </button>
              </div>
              <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 font-mono text-xs overflow-x-auto leading-relaxed">
                {hostSplitProcessCmd}
              </pre>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Option B: Direct Host Server — All-in-One Process
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Runs both the web interface and backend together in a single Node.js process on port 8120 (or 3000).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCommand('host-single', hostSingleProcessCmd)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer shrink-0"
                >
                  {copiedId === 'host-single' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'host-single' ? 'Copied' : 'Copy Commands'}</span>
                </button>
              </div>
              <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 font-mono text-xs overflow-x-auto leading-relaxed">
                {hostSingleProcessCmd}
              </pre>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
