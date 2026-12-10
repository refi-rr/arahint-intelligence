import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  dataDir: string;
  uploadsDir: string;
  dbPath: string;
  authSecret: string;
  adminBootstrapPasscode: string;
  geminiApiKey: string;
  prometheusScrapeToken: string;
  allowedSqliteDirs: string[];
  postgres: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    ssl: boolean;
  };
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  };
}

// Ephemeral in-memory fallback secret if AUTH_SECRET env var is not configured
const fallbackSecret = crypto.randomBytes(32).toString('hex');

function cleanEnv(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^["'](.*)["']$/, '$1').trim();
  if (!trimmed || trimmed === '""' || trimmed === "''" || /^MY_[A-Z0-9_]+$/.test(trimmed)) return '';
  return trimmed;
}

function resolveWritableDataDir(preferredDir: string): string {
  try {
    fs.mkdirSync(preferredDir, { recursive: true });
    fs.accessSync(preferredDir, fs.constants.W_OK);
    return preferredDir;
  } catch (err) {
    const fallbackDir = path.join(os.tmpdir(), 'arahint-data');
    fs.mkdirSync(fallbackDir, { recursive: true });
    console.warn(
      `[config] DATA_DIR "${preferredDir}" is not writable (${err instanceof Error ? err.message : 'EACCES'}); falling back to "${fallbackDir}". Fix volume ownership for node (uid 1000) to persist SQLite across container recreates.`
    );
    return fallbackDir;
  }
}

function resolvePersistentAuthSecret(dataDir: string): string {
  const envSecret = cleanEnv(process.env.AUTH_SECRET);
  if (envSecret) return envSecret;

  const secretFile = path.join(dataDir, '.auth-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const stored = fs.readFileSync(secretFile, 'utf8').trim();
      if (stored.length >= 32) return stored;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return fallbackSecret;
  }
}

export function loadConfig(): ServerConfig {
  const requestedDataDir = path.resolve(process.cwd(), cleanEnv(process.env.DATA_DIR) || './data');
  const dataDir = resolveWritableDataDir(requestedDataDir);
  const uploadsDir = path.resolve(dataDir, 'uploads');
  const dbPath = path.resolve(dataDir, 'opendeck.sqlite');
  const extraSqliteDirs = cleanEnv(process.env.ALLOWED_SQLITE_DIRS)
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d));

  return {
    port: Number(cleanEnv(process.env.PORT)) || 3000,
    dataDir,
    uploadsDir,
    dbPath,
    authSecret: resolvePersistentAuthSecret(dataDir),
    adminBootstrapPasscode: cleanEnv(process.env.OPENDECK_ADMIN_BOOTSTRAP_PASSCODE),
    geminiApiKey: cleanEnv(process.env.GEMINI_API_KEY),
    prometheusScrapeToken: cleanEnv(process.env.PROMETHEUS_SCRAPE_TOKEN),
    allowedSqliteDirs: [dataDir, ...extraSqliteDirs],
    postgres: {
      host: cleanEnv(process.env.PG_HOST),
      port: Number(cleanEnv(process.env.PG_PORT)) || 5432,
      database: cleanEnv(process.env.PG_DATABASE) || 'arahint',
      user: cleanEnv(process.env.PG_USER) || 'arahint',
      password: cleanEnv(process.env.PG_PASSWORD),
      ssl: cleanEnv(process.env.PG_SSL) === 'true',
    },
    s3: {
      endpoint: cleanEnv(process.env.S3_ENDPOINT),
      region: cleanEnv(process.env.S3_REGION) || 'us-east-1',
      bucket: cleanEnv(process.env.S3_BUCKET),
      accessKeyId: cleanEnv(process.env.S3_ACCESS_KEY_ID),
      secretAccessKey: cleanEnv(process.env.S3_SECRET_ACCESS_KEY),
      forcePathStyle: (cleanEnv(process.env.S3_FORCE_PATH_STYLE) || 'true') !== 'false',
    },
  };
}

export const config = loadConfig();
