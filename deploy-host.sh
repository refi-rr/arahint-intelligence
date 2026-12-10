#!/usr/bin/env bash
set -euo pipefail

# Arahint Intelligence — Non-Docker Direct Server Deployment Helper
# Supports:
#   1) separated: Backend API on port 3000 + Frontend Web Server on port 8120
#   2) unified:   Single process serving both Frontend & Backend on port 8120

MODE="separated"
FE_PORT="8120"
BE_PORT="3000"

for arg in "$@"; do
  case $arg in
    --mode=*) MODE="${arg#*=}" ;;
    --fe-port=*) FE_PORT="${arg#*=}" ;;
    --be-port=*) BE_PORT="${arg#*=}" ;;
  esac
done

echo "==> Installing dependencies & building Arahint Intelligence Frontend..."
npm install
npm run build

if [ "$MODE" = "unified" ]; then
  echo "==> Starting Unified Host Server on http://0.0.0.0:${FE_PORT}"
  PORT="$FE_PORT" NODE_ENV=production npx tsx server.ts
else
  echo "==> Starting Separated Host Backend on http://0.0.0.0:${BE_PORT} and Frontend on http://0.0.0.0:${FE_PORT}"
  PORT="$BE_PORT" API_ONLY=true CORS_ORIGIN="http://localhost:${FE_PORT}" NODE_ENV=production npx tsx server.ts &
  BE_PID=$!
  trap 'kill $BE_PID 2>/dev/null || true' EXIT
  FRONTEND_PORT="$FE_PORT" BACKEND_URL="http://127.0.0.1:${BE_PORT}" npx tsx deploy/frontend-host-server.ts
fi
