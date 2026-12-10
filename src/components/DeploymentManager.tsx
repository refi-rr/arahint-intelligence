import React, { useState } from 'react';
import { Check, Copy, Layers, Server, Terminal } from 'lucide-react';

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

  const dockerQuickStart = `# 1. Copy example settings
cp .env.example .env

# 2. Build and start separated Frontend (port 8120) and Backend (port 3000)
docker compose up -d --build

# 3. Check running services
docker compose ps`;

  const dockerComposePreview = `services:
  arahint-backend:
    build:
      context: .
      dockerfile: Dockerfile.backend
    container_name: arahint-backend
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - PORT=3000
      - DATA_DIR=/app/data
      - GEMINI_API_KEY=\${GEMINI_API_KEY:-}
    volumes:
      - arahint_data:/app/data

  arahint-frontend:
    build:
      context: .
      dockerfile: Dockerfile.frontend
    container_name: arahint-frontend
    restart: unless-stopped
    depends_on:
      - arahint-backend
    ports:
      - "8120:8120"
    environment:
      - BACKEND_UPSTREAM=http://arahint-backend:3000

volumes:
  arahint_data:`;

  const hostSingleProcessCmd = `# 1. Install packages and build web interface
npm install
npm run build

# 2. Start unified server (Frontend + Backend together on port 8120)
PORT=8120 NODE_ENV=production npx tsx server.ts

# Or use the ready-made deployment script:
./deploy-host.sh --mode=unified --fe-port=8120`;

  const hostSplitProcessCmd = `# 1. Build web interface
npm install
npm run build

# 2. Start Backend API on port 3000 and Frontend Web Server on port 8120
./deploy-host.sh --mode=separated --be-port=3000 --fe-port=8120`;

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-zinc-950 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-950 dark:text-zinc-50">
              Server Setup &amp; Deployment
            </h1>
            <p className="text-sm text-slate-600 dark:text-zinc-400">
              Run Arahint Intelligence with separated Docker Compose containers (Frontend on port 8120 + Backend on port 3000) or directly on your host server without Docker.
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
              <span>Docker Compose (Port 8120 + 3000)</span>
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

        {/* Summary Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <p className="text-xs text-slate-500 dark:text-zinc-400">Frontend Web Port</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              8120
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Dedicated web interface container (<code className="font-mono">http://localhost:8120</code>)
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <p className="text-xs text-slate-500 dark:text-zinc-400">Backend Service Port</p>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-950 dark:text-zinc-50">
              3000
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Separated API, database &amp; Python 3 automation engine
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-1">
            <p className="text-xs text-slate-500 dark:text-zinc-400">Flexible Modes</p>
            <p className="font-display text-lg font-semibold text-slate-950 dark:text-zinc-50">
              Docker or Native Host
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Switch between separated containers or direct Linux/macOS host processes anytime
            </p>
          </div>
        </div>

        {mode === 'docker' ? (
          <div className="space-y-6">
            <section className="rounded-xl border border-slate-200 dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    1. Start Separated Frontend (8120) &amp; Backend (3000) with Docker Compose
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    The web interface runs inside its own Nginx container on port 8120 and forwards API requests automatically to the backend container.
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
                    2. Included Files in Project Root
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    <code className="font-mono">docker-compose.yml</code>,{' '}
                    <code className="font-mono">Dockerfile.frontend</code> (Port 8120),{' '}
                    <code className="font-mono">Dockerfile.backend</code> (Port 3000), and{' '}
                    <code className="font-mono">deploy/nginx-frontend.conf</code> are ready in the project folder.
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
