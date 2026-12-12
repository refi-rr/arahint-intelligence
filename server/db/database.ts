import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';
import { DEFAULT_NON_ADMIN_MENUS, sanitizeNonAdminMenus } from '../lib/accessControl.ts';
import { parseOpenWebUIPythonTool } from '../lib/pythonToolEngine.ts';
import { chunkText } from '../lib/ragEngine.ts';
import { computeDeterministicEmbedding768 } from '../services/gemini.ts';
import type {
  ChatAttachment,
  ChatConversation,
  ChatJobSnapshot,
  ChatJobStatus,
  ChatMessage,
  DocumentChunk,
  KnowledgeCollection,
  KnowledgeDocument,
  MessageGovernanceMeta,
  ModelParameters,
  ModelProfileRecord,
  NonAdminMenuId,
  PersonalAccessTokenRecord,
  ProviderRecord,
  ProviderType,
  RagCitation,
  StorageBackendType,
  TenantRecord,
  TokenScope,
  ToolCallTrace,
  ToolDefinitionRecord,
  ToolParametersSchema,
  UserRecord,
  UserRole,
} from '../types.ts';

let dbInstance: DatabaseSync | null = null;

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });

  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      plan TEXT NOT NULL DEFAULT 'starter',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      allowed_models_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS personal_access_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      expires_at TEXT,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL,
      models_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS model_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL,
      base_model_id TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      knowledge_ids_json TEXT NOT NULL DEFAULT '[]',
      tool_ids_json TEXT NOT NULL DEFAULT '[]',
      access_control TEXT NOT NULL DEFAULT 'restricted',
      allowed_user_ids_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS knowledge_collections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      chunk_size INTEGER NOT NULL DEFAULT 700,
      chunk_overlap INTEGER NOT NULL DEFAULT 120,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS knowledge_documents (
      id TEXT PRIMARY KEY,
      collection_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      storage_backend TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'indexed',
      created_at TEXT NOT NULL,
      FOREIGN KEY (collection_id) REFERENCES knowledge_collections(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      collection_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      token_estimate INTEGER NOT NULL,
      embedding_json TEXT,
      FOREIGN KEY (document_id) REFERENCES knowledge_documents(id) ON DELETE CASCADE,
      FOREIGN KEY (collection_id) REFERENCES knowledge_collections(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tools (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      kind TEXT NOT NULL,
      webhook_url TEXT NOT NULL DEFAULT '',
      webhook_method TEXT NOT NULL DEFAULT 'POST',
      python_code TEXT NOT NULL DEFAULT '',
      python_entrypoint TEXT NOT NULL DEFAULT '',
      valves_json TEXT NOT NULL DEFAULT '{}',
      parameters_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      model_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      collection_ids_json TEXT NOT NULL DEFAULT '[]',
      tool_ids_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT,
      model_id TEXT,
      citations_json TEXT,
      tool_calls_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_jobs (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      status TEXT NOT NULL,
      partial_content TEXT NOT NULL DEFAULT '',
      reasoning TEXT NOT NULL DEFAULT '',
      citations_json TEXT NOT NULL DEFAULT '[]',
      tool_calls_json TEXT NOT NULL DEFAULT '[]',
      assistant_message_id TEXT,
      error_message TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chat_jobs_chat_status ON chat_jobs(chat_id, status);
    CREATE INDEX IF NOT EXISTS idx_chat_jobs_user_status ON chat_jobs(user_id, status);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Safe schema upgrades for pre-existing local SQLite databases
  ensureColumn(db, 'users', 'tenant_id', 'TEXT');
  ensureColumn(db, 'users', 'allowed_models_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'users', 'allowed_menus_json', 'TEXT');
  ensureColumn(db, 'tools', 'python_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'tools', 'python_entrypoint', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'tools', 'valves_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'model_profiles', 'skill_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'model_profiles', 'params_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'chats', 'skill_ids_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'chats', 'params_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'chat_messages', 'attachments_json', 'TEXT');
  ensureColumn(db, 'chat_messages', 'reasoning', 'TEXT');
  ensureColumn(db, 'chat_messages', 'governance_json', 'TEXT');

  dbInstance = db;
  return db;
}

// --- Settings ---
export function getAppSetting<T>(key: string): T | null {
  const db = getDb();
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get(key) as { value_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export function setAppSetting(key: string, value: unknown): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(key, JSON.stringify(value), now);
}

const NON_ADMIN_DEFAULT_MENUS_KEY = 'non_admin_default_menus';

export function getDefaultNonAdminMenus(): NonAdminMenuId[] {
  const stored = getAppSetting<unknown>(NON_ADMIN_DEFAULT_MENUS_KEY);
  if (Array.isArray(stored)) {
    return sanitizeNonAdminMenus(stored);
  }
  return [...DEFAULT_NON_ADMIN_MENUS];
}

export function setDefaultNonAdminMenus(menus: unknown): NonAdminMenuId[] {
  const sanitized = sanitizeNonAdminMenus(menus);
  setAppSetting(NON_ADMIN_DEFAULT_MENUS_KEY, sanitized);
  return sanitized;
}

// --- Tenants ---
function mapTenant(row: Record<string, unknown>): TenantRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    plan: row.plan as 'starter' | 'pro' | 'enterprise',
    status: row.status as 'active' | 'suspended',
    createdAt: String(row.created_at),
  };
}

export function listTenants(): Array<TenantRecord & { userCount: number }> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id) AS user_count
       FROM tenants t
       ORDER BY t.created_at ASC`
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    ...mapTenant(r),
    userCount: Number(r.user_count || 0),
  }));
}

export function findTenantById(id: string): TenantRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapTenant(row) : null;
}

export function findTenantBySlug(slug: string): TenantRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM tenants WHERE LOWER(slug) = LOWER(?)')
    .get(slug.trim()) as Record<string, unknown> | undefined;
  return row ? mapTenant(row) : null;
}

export function createTenant(input: {
  name: string;
  slug: string;
  plan?: 'starter' | 'pro' | 'enterprise';
}): TenantRecord {
  const db = getDb();
  const rec: TenantRecord = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    slug: input.slug.trim().toLowerCase(),
    plan: input.plan || 'starter',
    status: 'active',
    createdAt: new Date().toISOString(),
  };
  db.prepare(
    'INSERT INTO tenants (id, name, slug, plan, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(rec.id, rec.name, rec.slug, rec.plan, rec.status, rec.createdAt);
  return rec;
}

export function deleteTenant(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

// --- Users ---
function mapUser(row: Record<string, unknown>): UserRecord {
  let allowedModelIds: string[] = [];
  try {
    allowedModelIds = row.allowed_models_json
      ? (JSON.parse(String(row.allowed_models_json)) as string[])
      : [];
  } catch {
    allowedModelIds = [];
  }
  let allowedMenus: NonAdminMenuId[] | null = null;
  if (row.allowed_menus_json !== null && row.allowed_menus_json !== undefined && String(row.allowed_menus_json).trim() !== '') {
    try {
      const parsed = JSON.parse(String(row.allowed_menus_json));
      allowedMenus = Array.isArray(parsed) ? sanitizeNonAdminMenus(parsed) : null;
    } catch {
      allowedMenus = null;
    }
  }
  return {
    id: String(row.id),
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    name: String(row.name),
    email: String(row.email),
    role: row.role as UserRole,
    passwordHash: String(row.password_hash),
    allowedModelIds,
    allowedMenus,
    createdAt: String(row.created_at),
  };
}

export function countUsers(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  return Number(row.count);
}

export function findUserByEmail(email: string): UserRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)')
    .get(email.trim()) as Record<string, unknown> | undefined;
  return row ? mapUser(row) : null;
}

export function findUserById(id: string): UserRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapUser(row) : null;
}

export function listUsers(): Array<UserRecord & { tenantName?: string }> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.*, t.name AS tenant_name
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
       ORDER BY u.created_at ASC`
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    ...mapUser(r),
    tenantName: r.tenant_name ? String(r.tenant_name) : undefined,
  }));
}

export function createUser(input: {
  name: string;
  email: string;
  role: UserRole;
  passwordHash: string;
  tenantId?: string | null;
  allowedModelIds?: string[];
  allowedMenus?: NonAdminMenuId[] | null;
  bootstrapWorkspace?: boolean;
}): UserRecord {
  const db = getDb();
  const isFirstUser = countUsers() === 0;
  let tenantId = input.tenantId ?? null;

  if (isFirstUser && !tenantId) {
    const existingDefault = findTenantBySlug('default-org');
    const defaultTenant =
      existingDefault ||
      createTenant({
        name: 'Default Organization',
        slug: 'default-org',
        plan: 'enterprise',
      });
    tenantId = defaultTenant.id;
  }

  const normalizedMenus =
    input.role === 'admin' || !Array.isArray(input.allowedMenus)
      ? null
      : sanitizeNonAdminMenus(input.allowedMenus);

  const user: UserRecord = {
    id: crypto.randomUUID(),
    tenantId,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    role: input.role,
    passwordHash: input.passwordHash,
    allowedModelIds: Array.from(new Set(input.allowedModelIds || [])),
    allowedMenus: normalizedMenus,
    createdAt: new Date().toISOString(),
  };

  db.prepare(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, allowed_models_json, allowed_menus_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    user.id,
    user.tenantId,
    user.name,
    user.email,
    user.role,
    user.passwordHash,
    JSON.stringify(user.allowedModelIds),
    user.allowedMenus ? JSON.stringify(user.allowedMenus) : null,
    user.createdAt
  );

  if (isFirstUser || input.bootstrapWorkspace) {
    seedInitialWorkspace(user.id);
  }

  return user;
}

export function updateUserRole(userId: string, role: UserRole): boolean {
  const db = getDb();
  const result = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  return Number(result.changes) > 0;
}

export function updateUserAllowedModels(userId: string, allowedModelIds: string[]): UserRecord | null {
  const existing = findUserById(userId);
  if (!existing) return null;
  const deduped = Array.from(new Set(allowedModelIds.map((m) => m.trim()).filter(Boolean)));
  const db = getDb();
  db.prepare('UPDATE users SET allowed_models_json = ? WHERE id = ?').run(
    JSON.stringify(deduped),
    userId
  );
  return { ...existing, allowedModelIds: deduped };
}

export function updateUserAllowedMenus(
  userId: string,
  allowedMenus: NonAdminMenuId[] | null
): UserRecord | null {
  const existing = findUserById(userId);
  if (!existing) return null;
  const normalized =
    allowedMenus === null ? null : sanitizeNonAdminMenus(allowedMenus);
  const db = getDb();
  db.prepare('UPDATE users SET allowed_menus_json = ? WHERE id = ?').run(
    normalized === null ? null : JSON.stringify(normalized),
    userId
  );
  return { ...existing, allowedMenus: normalized };
}

// --- Personal Access Tokens ---
function mapToken(row: Record<string, unknown>): PersonalAccessTokenRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    prefix: String(row.prefix),
    tokenHash: String(row.token_hash),
    scopes: JSON.parse(String(row.scopes_json)) as TokenScope[],
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    createdAt: String(row.created_at),
  };
}

export function listTokensByUser(userId: string): PersonalAccessTokenRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM personal_access_tokens WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as Record<string, unknown>[];
  return rows.map(mapToken);
}

export function listAllTokensWithUsers(): Array<
  PersonalAccessTokenRecord & { userName: string; userEmail: string; userRole: UserRole }
> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT pat.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
       FROM personal_access_tokens pat
       INNER JOIN users u ON u.id = pat.user_id
       ORDER BY pat.created_at DESC`
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    ...mapToken(r),
    userName: String(r.user_name),
    userEmail: String(r.user_email),
    userRole: r.user_role as UserRole,
  }));
}

export function createPersonalAccessTokenRecord(input: {
  userId: string;
  name: string;
  prefix: string;
  tokenHash: string;
  scopes: TokenScope[];
  expiresAt: string | null;
}): PersonalAccessTokenRecord {
  const db = getDb();
  const rec: PersonalAccessTokenRecord = {
    id: crypto.randomUUID(),
    userId: input.userId,
    name: input.name.trim(),
    prefix: input.prefix,
    tokenHash: input.tokenHash,
    scopes: input.scopes,
    expiresAt: input.expiresAt,
    lastUsedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO personal_access_tokens (id, user_id, name, prefix, token_hash, scopes_json, expires_at, last_used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.id,
    rec.userId,
    rec.name,
    rec.prefix,
    rec.tokenHash,
    JSON.stringify(rec.scopes),
    rec.expiresAt,
    rec.lastUsedAt,
    rec.createdAt
  );
  return rec;
}

export function findTokenByHash(tokenHash: string): PersonalAccessTokenRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM personal_access_tokens WHERE token_hash = ?')
    .get(tokenHash) as Record<string, unknown> | undefined;
  return row ? mapToken(row) : null;
}

export function touchTokenLastUsed(tokenId: string): void {
  const db = getDb();
  db.prepare('UPDATE personal_access_tokens SET last_used_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    tokenId
  );
}

export function revokePersonalAccessToken(tokenId: string, userId?: string): boolean {
  const db = getDb();
  if (userId) {
    const result = db
      .prepare('DELETE FROM personal_access_tokens WHERE id = ? AND user_id = ?')
      .run(tokenId, userId);
    return Number(result.changes) > 0;
  }
  const result = db.prepare('DELETE FROM personal_access_tokens WHERE id = ?').run(tokenId);
  return Number(result.changes) > 0;
}

// --- Providers (Workspace-wide, Admin-managed) ---
function mapProvider(row: Record<string, unknown>): ProviderRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    type: row.type as ProviderType,
    baseUrl: String(row.base_url),
    apiKey: String(row.api_key),
    models: JSON.parse(String(row.models_json)) as string[],
    enabled: Boolean(row.enabled),
    isSystem: Boolean(row.is_system),
    createdAt: String(row.created_at),
  };
}

export function listAllProviders(): ProviderRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM providers ORDER BY is_system DESC, created_at ASC')
    .all() as Record<string, unknown>[];
  return rows.map(mapProvider);
}

export function getProviderByIdAny(id: string): ProviderRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapProvider(row) : null;
}

export function createProviderRecord(input: {
  userId: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  models: string[];
  enabled?: boolean;
  isSystem?: boolean;
}): ProviderRecord {
  const db = getDb();
  const rec: ProviderRecord = {
    id: crypto.randomUUID(),
    userId: input.userId,
    name: input.name.trim(),
    type: input.type,
    baseUrl: input.baseUrl.trim(),
    apiKey: input.apiKey.trim(),
    models: input.models,
    enabled: input.enabled ?? true,
    isSystem: input.isSystem ?? false,
    createdAt: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO providers (id, user_id, name, type, base_url, api_key, models_json, enabled, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.id,
    rec.userId,
    rec.name,
    rec.type,
    rec.baseUrl,
    rec.apiKey,
    JSON.stringify(rec.models),
    rec.enabled ? 1 : 0,
    rec.isSystem ? 1 : 0,
    rec.createdAt
  );
  return rec;
}

export function updateProviderRecordAny(
  id: string,
  patch: Partial<{
    name: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
    enabled: boolean;
  }>
): ProviderRecord | null {
  const existing = getProviderByIdAny(id);
  if (!existing) return null;
  const db = getDb();
  const updated: ProviderRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl.trim() : existing.baseUrl,
    apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : existing.apiKey,
    models: patch.models !== undefined ? patch.models : existing.models,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
  };
  db.prepare(
    `UPDATE providers SET name = ?, base_url = ?, api_key = ?, models_json = ?, enabled = ?
     WHERE id = ?`
  ).run(
    updated.name,
    updated.baseUrl,
    updated.apiKey,
    JSON.stringify(updated.models),
    updated.enabled ? 1 : 0,
    id
  );
  return updated;
}

export function deleteProviderRecordAny(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM providers WHERE id = ? AND is_system = 0').run(id);
  return Number(result.changes) > 0;
}

// --- Mapped Model Profiles (Model -> Knowledge, Tools & User ACL) ---
function mapModelProfile(row: Record<string, unknown>): ModelProfileRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description),
    providerId: String(row.provider_id),
    baseModelId: String(row.base_model_id),
    systemPrompt: String(row.system_prompt),
    knowledgeIds: JSON.parse(String(row.knowledge_ids_json || '[]')) as string[],
    toolIds: JSON.parse(String(row.tool_ids_json || '[]')) as string[],
    skillIds: JSON.parse(String(row.skill_ids_json || '[]')) as string[],
    modelParams: JSON.parse(String(row.params_json || '{}')) as ModelParameters,
    accessControl: (row.access_control === 'public' ? 'public' : 'restricted') as
      | 'public'
      | 'restricted',
    allowedUserIds: JSON.parse(String(row.allowed_user_ids_json || '[]')) as string[],
    enabled: Boolean(row.enabled),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listModelProfiles(): ModelProfileRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM model_profiles ORDER BY updated_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapModelProfile);
}

export function getModelProfileById(id: string): ModelProfileRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM model_profiles WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapModelProfile(row) : null;
}

export function createModelProfile(input: {
  id: string;
  name: string;
  description?: string;
  providerId: string;
  baseModelId: string;
  systemPrompt?: string;
  knowledgeIds?: string[];
  toolIds?: string[];
  skillIds?: string[];
  modelParams?: ModelParameters;
  accessControl?: 'public' | 'restricted';
  allowedUserIds?: string[];
  enabled?: boolean;
  createdBy: string;
}): ModelProfileRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const rec: ModelProfileRecord = {
    id: input.id.trim().toLowerCase(),
    name: input.name.trim(),
    description: (input.description || '').trim(),
    providerId: input.providerId,
    baseModelId: input.baseModelId.trim(),
    systemPrompt: input.systemPrompt || '',
    knowledgeIds: Array.from(new Set(input.knowledgeIds || [])),
    toolIds: Array.from(new Set(input.toolIds || [])),
    skillIds: Array.from(new Set(input.skillIds || [])),
    modelParams: input.modelParams || {},
    accessControl: input.accessControl || 'restricted',
    allowedUserIds: Array.from(new Set(input.allowedUserIds || [])),
    enabled: input.enabled ?? true,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
  db.prepare(
    `INSERT INTO model_profiles (
      id, name, description, provider_id, base_model_id, system_prompt,
      knowledge_ids_json, tool_ids_json, skill_ids_json, params_json,
      access_control, allowed_user_ids_json,
      enabled, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.id,
    rec.name,
    rec.description,
    rec.providerId,
    rec.baseModelId,
    rec.systemPrompt,
    JSON.stringify(rec.knowledgeIds),
    JSON.stringify(rec.toolIds),
    JSON.stringify(rec.skillIds || []),
    JSON.stringify(rec.modelParams || {}),
    rec.accessControl,
    JSON.stringify(rec.allowedUserIds),
    rec.enabled ? 1 : 0,
    rec.createdBy,
    rec.createdAt,
    rec.updatedAt
  );
  return rec;
}

export function updateModelProfile(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    providerId: string;
    baseModelId: string;
    systemPrompt: string;
    knowledgeIds: string[];
    toolIds: string[];
    skillIds: string[];
    modelParams: ModelParameters;
    accessControl: 'public' | 'restricted';
    allowedUserIds: string[];
    enabled: boolean;
  }>
): ModelProfileRecord | null {
  const existing = getModelProfileById(id);
  if (!existing) return null;
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ModelProfileRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    providerId: patch.providerId ?? existing.providerId,
    baseModelId: patch.baseModelId !== undefined ? patch.baseModelId.trim() : existing.baseModelId,
    systemPrompt: patch.systemPrompt !== undefined ? patch.systemPrompt : existing.systemPrompt,
    knowledgeIds:
      patch.knowledgeIds !== undefined ? Array.from(new Set(patch.knowledgeIds)) : existing.knowledgeIds,
    toolIds: patch.toolIds !== undefined ? Array.from(new Set(patch.toolIds)) : existing.toolIds,
    skillIds:
      patch.skillIds !== undefined ? Array.from(new Set(patch.skillIds)) : existing.skillIds || [],
    modelParams: patch.modelParams !== undefined ? patch.modelParams : existing.modelParams || {},
    accessControl: patch.accessControl ?? existing.accessControl,
    allowedUserIds:
      patch.allowedUserIds !== undefined
        ? Array.from(new Set(patch.allowedUserIds))
        : existing.allowedUserIds,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    updatedAt: now,
  };
  db.prepare(
    `UPDATE model_profiles
     SET name = ?, description = ?, provider_id = ?, base_model_id = ?, system_prompt = ?,
         knowledge_ids_json = ?, tool_ids_json = ?, skill_ids_json = ?, params_json = ?,
         access_control = ?, allowed_user_ids_json = ?,
         enabled = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    updated.name,
    updated.description,
    updated.providerId,
    updated.baseModelId,
    updated.systemPrompt,
    JSON.stringify(updated.knowledgeIds),
    JSON.stringify(updated.toolIds),
    JSON.stringify(updated.skillIds || []),
    JSON.stringify(updated.modelParams || {}),
    updated.accessControl,
    JSON.stringify(updated.allowedUserIds),
    updated.enabled ? 1 : 0,
    updated.updatedAt,
    id
  );
  return updated;
}

export function deleteModelProfile(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM model_profiles WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

// --- Knowledge Collections & Documents (Workspace-wide RAG Knowledge Base) ---
export function listAllCollections(): KnowledgeCollection[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT kc.*,
        (SELECT COUNT(*) FROM knowledge_documents kd WHERE kd.collection_id = kc.id) AS doc_count,
        (SELECT COUNT(*) FROM document_chunks dc WHERE dc.collection_id = kc.id) AS chunk_count
       FROM knowledge_collections kc
       ORDER BY kc.updated_at DESC`
    )
    .all() as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    name: String(r.name),
    description: String(r.description),
    chunkSize: Number(r.chunk_size),
    chunkOverlap: Number(r.chunk_overlap),
    documentCount: Number(r.doc_count || 0),
    chunkCount: Number(r.chunk_count || 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export function getCollectionByIdAny(id: string): KnowledgeCollection | null {
  return listAllCollections().find((c) => c.id === id) || null;
}

export function createCollectionRecord(input: {
  userId: string;
  name: string;
  description: string;
  chunkSize?: number;
  chunkOverlap?: number;
}): KnowledgeCollection {
  const db = getDb();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const chunkSize = input.chunkSize ?? 700;
  const chunkOverlap = input.chunkOverlap ?? 120;
  db.prepare(
    `INSERT INTO knowledge_collections (id, user_id, name, description, chunk_size, chunk_overlap, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.userId, input.name.trim(), input.description.trim(), chunkSize, chunkOverlap, now, now);

  return {
    id,
    userId: input.userId,
    name: input.name.trim(),
    description: input.description.trim(),
    chunkSize,
    chunkOverlap,
    documentCount: 0,
    chunkCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export function deleteCollectionRecordAny(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM knowledge_collections WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function listDocumentsByCollectionAny(collectionId: string): KnowledgeDocument[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM knowledge_documents WHERE collection_id = ? ORDER BY created_at DESC')
    .all(collectionId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    collectionId: String(r.collection_id),
    userId: String(r.user_id),
    filename: String(r.filename),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    storageBackend: r.storage_backend as StorageBackendType,
    storageKey: String(r.storage_key),
    chunkCount: Number(r.chunk_count),
    status: r.status as 'indexed' | 'error',
    createdAt: String(r.created_at),
  }));
}

export function getDocumentByIdAny(docId: string): KnowledgeDocument | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM knowledge_documents WHERE id = ?').get(docId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    collectionId: String(r.collection_id),
    userId: String(r.user_id),
    filename: String(r.filename),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    storageBackend: r.storage_backend as StorageBackendType,
    storageKey: String(r.storage_key),
    chunkCount: Number(r.chunk_count),
    status: r.status as 'indexed' | 'error',
    createdAt: String(r.created_at),
  };
}

export function createDocumentWithChunks(input: {
  collectionId: string;
  userId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageBackend: StorageBackendType;
  storageKey: string;
  chunks: Array<{ index: number; content: string; tokenEstimate: number; embedding: number[] | null }>;
}): KnowledgeDocument {
  const db = getDb();
  const docId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO knowledge_documents (id, collection_id, user_id, filename, mime_type, size_bytes, storage_backend, storage_key, chunk_count, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexed', ?)`
  ).run(
    docId,
    input.collectionId,
    input.userId,
    input.filename,
    input.mimeType,
    input.sizeBytes,
    input.storageBackend,
    input.storageKey,
    input.chunks.length,
    now
  );

  const insertChunk = db.prepare(
    `INSERT INTO document_chunks (id, document_id, collection_id, chunk_index, content, token_estimate, embedding_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const ch of input.chunks) {
    insertChunk.run(
      crypto.randomUUID(),
      docId,
      input.collectionId,
      ch.index,
      ch.content,
      ch.tokenEstimate,
      ch.embedding ? JSON.stringify(ch.embedding) : null
    );
  }

  db.prepare('UPDATE knowledge_collections SET updated_at = ? WHERE id = ?').run(
    now,
    input.collectionId
  );

  return {
    id: docId,
    collectionId: input.collectionId,
    userId: input.userId,
    filename: input.filename,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    storageBackend: input.storageBackend,
    storageKey: input.storageKey,
    chunkCount: input.chunks.length,
    status: 'indexed',
    createdAt: now,
  };
}

export function deleteDocumentRecordAny(docId: string): KnowledgeDocument | null {
  const doc = getDocumentByIdAny(docId);
  if (!doc) return null;
  const db = getDb();
  db.prepare('DELETE FROM knowledge_documents WHERE id = ?').run(docId);
  db.prepare('UPDATE knowledge_collections SET updated_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    doc.collectionId
  );
  return doc;
}

export function listChunksByDocumentAny(docId: string): DocumentChunk[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM document_chunks WHERE document_id = ? ORDER BY chunk_index ASC')
    .all(docId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    documentId: String(r.document_id),
    collectionId: String(r.collection_id),
    chunkIndex: Number(r.chunk_index),
    content: String(r.content),
    tokenEstimate: Number(r.token_estimate),
    embedding: r.embedding_json ? (JSON.parse(String(r.embedding_json)) as number[]) : null,
  }));
}

export function getSearchableChunks(collectionIds?: string[]) {
  const db = getDb();
  let rows: Record<string, unknown>[];
  if (collectionIds && collectionIds.length > 0) {
    const placeholders = collectionIds.map(() => '?').join(', ');
    rows = db
      .prepare(
        `SELECT dc.id, dc.document_id, dc.collection_id, dc.chunk_index, dc.content, dc.embedding_json,
                kd.filename AS document_name, kc.name AS collection_name
         FROM document_chunks dc
         INNER JOIN knowledge_documents kd ON kd.id = dc.document_id
         INNER JOIN knowledge_collections kc ON kc.id = dc.collection_id
         WHERE dc.collection_id IN (${placeholders})`
      )
      .all(...collectionIds) as Record<string, unknown>[];
  } else {
    rows = db
      .prepare(
        `SELECT dc.id, dc.document_id, dc.collection_id, dc.chunk_index, dc.content, dc.embedding_json,
                kd.filename AS document_name, kc.name AS collection_name
         FROM document_chunks dc
         INNER JOIN knowledge_documents kd ON kd.id = dc.document_id
         INNER JOIN knowledge_collections kc ON kc.id = dc.collection_id`
      )
      .all() as Record<string, unknown>[];
  }

  return rows.map((r) => ({
    id: String(r.id),
    documentId: String(r.document_id),
    documentName: String(r.document_name),
    collectionId: String(r.collection_id),
    collectionName: String(r.collection_name),
    chunkIndex: Number(r.chunk_index),
    content: String(r.content),
    embedding: r.embedding_json ? (JSON.parse(String(r.embedding_json)) as number[]) : null,
  }));
}

// --- Tools (Workspace-wide, Admin-authored) ---
function mapTool(row: Record<string, unknown>): ToolDefinitionRecord {
  let valves: Record<string, unknown> = {};
  try {
    valves = row.valves_json
      ? (JSON.parse(String(row.valves_json)) as Record<string, unknown>)
      : {};
  } catch {
    valves = {};
  }
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    description: String(row.description),
    kind: row.kind as 'builtin' | 'webhook' | 'python',
    webhookUrl: String(row.webhook_url || ''),
    webhookMethod: (row.webhook_method || 'POST') as 'POST' | 'GET',
    pythonCode: String(row.python_code || ''),
    pythonEntrypoint: String(row.python_entrypoint || ''),
    valves,
    parameters: JSON.parse(String(row.parameters_json)) as ToolParametersSchema,
    enabled: Boolean(row.enabled),
    createdAt: String(row.created_at),
  };
}

export function listAllTools(): ToolDefinitionRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM tools
       ORDER BY CASE kind WHEN 'python' THEN 0 WHEN 'builtin' THEN 1 ELSE 2 END, created_at ASC`
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapTool);
}

export function getToolByIdAny(id: string): ToolDefinitionRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM tools WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapTool(row) : null;
}

export function createToolRecord(input: {
  userId: string;
  name: string;
  description: string;
  kind: 'builtin' | 'webhook' | 'python';
  webhookUrl?: string;
  webhookMethod?: 'POST' | 'GET';
  pythonCode?: string;
  pythonEntrypoint?: string;
  valves?: Record<string, unknown>;
  parameters: ToolParametersSchema;
  enabled?: boolean;
}): ToolDefinitionRecord {
  const db = getDb();
  const rec: ToolDefinitionRecord = {
    id: crypto.randomUUID(),
    userId: input.userId,
    name: input.name.trim(),
    description: input.description.trim(),
    kind: input.kind,
    webhookUrl: input.webhookUrl?.trim() || '',
    webhookMethod: input.webhookMethod || 'POST',
    pythonCode: input.pythonCode || '',
    pythonEntrypoint: input.pythonEntrypoint?.trim() || '',
    valves: input.valves || {},
    parameters: input.parameters,
    enabled: input.enabled ?? true,
    createdAt: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO tools (
       id, user_id, name, description, kind, webhook_url, webhook_method,
       python_code, python_entrypoint, valves_json, parameters_json, enabled, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.id,
    rec.userId,
    rec.name,
    rec.description,
    rec.kind,
    rec.webhookUrl,
    rec.webhookMethod,
    rec.pythonCode,
    rec.pythonEntrypoint,
    JSON.stringify(rec.valves || {}),
    JSON.stringify(rec.parameters),
    rec.enabled ? 1 : 0,
    rec.createdAt
  );
  return rec;
}

export function updateToolRecordAny(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    webhookUrl: string;
    webhookMethod: 'POST' | 'GET';
    pythonCode: string;
    pythonEntrypoint: string;
    valves: Record<string, unknown>;
    parameters: ToolParametersSchema;
    enabled: boolean;
  }>
): ToolDefinitionRecord | null {
  const existing = getToolByIdAny(id);
  if (!existing) return null;
  const db = getDb();
  const updated: ToolDefinitionRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    webhookUrl: patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : existing.webhookUrl,
    webhookMethod: patch.webhookMethod ?? existing.webhookMethod,
    pythonCode: patch.pythonCode !== undefined ? patch.pythonCode : existing.pythonCode,
    pythonEntrypoint:
      patch.pythonEntrypoint !== undefined ? patch.pythonEntrypoint.trim() : existing.pythonEntrypoint,
    valves: patch.valves !== undefined ? patch.valves : existing.valves || {},
    parameters: patch.parameters ?? existing.parameters,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
  };
  db.prepare(
    `UPDATE tools
     SET name = ?, description = ?, webhook_url = ?, webhook_method = ?,
         python_code = ?, python_entrypoint = ?, valves_json = ?, parameters_json = ?, enabled = ?
     WHERE id = ?`
  ).run(
    updated.name,
    updated.description,
    updated.webhookUrl,
    updated.webhookMethod,
    updated.pythonCode,
    updated.pythonEntrypoint,
    JSON.stringify(updated.valves || {}),
    JSON.stringify(updated.parameters),
    updated.enabled ? 1 : 0,
    id
  );
  return updated;
}

export function deleteToolRecordAny(id: string): boolean {
  const db = getDb();
  const result = db.prepare("DELETE FROM tools WHERE id = ? AND kind != 'builtin'").run(id);
  return Number(result.changes) > 0;
}

// --- Chats & Messages (Strictly Per-User) ---
function mapChat(row: Record<string, unknown>): ChatConversation {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    title: String(row.title),
    modelId: String(row.model_id),
    providerId: String(row.provider_id),
    systemPrompt: String(row.system_prompt),
    collectionIds: JSON.parse(String(row.collection_ids_json || '[]')) as string[],
    toolIds: JSON.parse(String(row.tool_ids_json || '[]')) as string[],
    skillIds: JSON.parse(String(row.skill_ids_json || '[]')) as string[],
    modelParams: JSON.parse(String(row.params_json || '{}')) as ModelParameters,
    pinned: Boolean(row.pinned),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMessage(row: Record<string, unknown>): ChatMessage {
  return {
    id: String(row.id),
    chatId: String(row.chat_id),
    role: row.role as 'user' | 'assistant' | 'system',
    content: String(row.content),
    attachments: row.attachments_json
      ? (JSON.parse(String(row.attachments_json)) as ChatAttachment[])
      : undefined,
    reasoning: row.reasoning ? String(row.reasoning) : undefined,
    modelId: row.model_id ? String(row.model_id) : undefined,
    citations: row.citations_json ? (JSON.parse(String(row.citations_json)) as RagCitation[]) : undefined,
    toolCalls: row.tool_calls_json
      ? (JSON.parse(String(row.tool_calls_json)) as ToolCallTrace[])
      : undefined,
    governanceMeta: row.governance_json
      ? (JSON.parse(String(row.governance_json)) as MessageGovernanceMeta)
      : undefined,
    createdAt: String(row.created_at),
  };
}

export function listChatsByUser(userId: string): ChatConversation[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM chats WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC')
    .all(userId) as Record<string, unknown>[];
  return rows.map(mapChat);
}

export function getChatById(chatId: string, userId: string): ChatConversation | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM chats WHERE id = ? AND user_id = ?')
    .get(chatId, userId) as Record<string, unknown> | undefined;
  return row ? mapChat(row) : null;
}

export function createChatRecord(input: {
  userId: string;
  title?: string;
  modelId: string;
  providerId: string;
  systemPrompt?: string;
  collectionIds?: string[];
  toolIds?: string[];
  skillIds?: string[];
  modelParams?: ModelParameters;
}): ChatConversation {
  const db = getDb();
  const now = new Date().toISOString();
  const rec: ChatConversation = {
    id: crypto.randomUUID(),
    userId: input.userId,
    title: input.title?.trim() || 'New Chat',
    modelId: input.modelId,
    providerId: input.providerId,
    systemPrompt: input.systemPrompt || '',
    collectionIds: input.collectionIds || [],
    toolIds: input.toolIds || [],
    skillIds: input.skillIds || [],
    modelParams: input.modelParams || {},
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
  db.prepare(
    `INSERT INTO chats (id, user_id, title, model_id, provider_id, system_prompt, collection_ids_json, tool_ids_json, skill_ids_json, params_json, pinned, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    rec.id,
    rec.userId,
    rec.title,
    rec.modelId,
    rec.providerId,
    rec.systemPrompt,
    JSON.stringify(rec.collectionIds),
    JSON.stringify(rec.toolIds),
    JSON.stringify(rec.skillIds || []),
    JSON.stringify(rec.modelParams || {}),
    rec.createdAt,
    rec.updatedAt
  );
  return rec;
}

export function updateChatRecord(
  chatId: string,
  userId: string,
  patch: Partial<{
    title: string;
    modelId: string;
    providerId: string;
    systemPrompt: string;
    collectionIds: string[];
    toolIds: string[];
    skillIds: string[];
    modelParams: ModelParameters;
    pinned: boolean;
  }>
): ChatConversation | null {
  const existing = getChatById(chatId, userId);
  if (!existing) return null;
  const db = getDb();
  const now = new Date().toISOString();
  const updated: ChatConversation = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
    modelId: patch.modelId ?? existing.modelId,
    providerId: patch.providerId ?? existing.providerId,
    systemPrompt: patch.systemPrompt !== undefined ? patch.systemPrompt : existing.systemPrompt,
    collectionIds: patch.collectionIds ?? existing.collectionIds,
    toolIds: patch.toolIds ?? existing.toolIds,
    skillIds: patch.skillIds ?? existing.skillIds ?? [],
    modelParams: patch.modelParams !== undefined ? patch.modelParams : existing.modelParams || {},
    pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
    updatedAt: now,
  };
  db.prepare(
    `UPDATE chats
     SET title = ?, model_id = ?, provider_id = ?, system_prompt = ?, collection_ids_json = ?, tool_ids_json = ?, skill_ids_json = ?, params_json = ?, pinned = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(
    updated.title,
    updated.modelId,
    updated.providerId,
    updated.systemPrompt,
    JSON.stringify(updated.collectionIds),
    JSON.stringify(updated.toolIds),
    JSON.stringify(updated.skillIds || []),
    JSON.stringify(updated.modelParams || {}),
    updated.pinned ? 1 : 0,
    updated.updatedAt,
    chatId,
    userId
  );
  return updated;
}

export function deleteChatRecord(chatId: string, userId: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM chats WHERE id = ? AND user_id = ?').run(chatId, userId);
  return Number(result.changes) > 0;
}

export function listMessagesByChat(chatId: string, userId: string): ChatMessage[] {
  const chat = getChatById(chatId, userId);
  if (!chat) return [];
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at ASC')
    .all(chatId) as Record<string, unknown>[];
  return rows.map(mapMessage);
}

export function appendChatMessage(input: {
  chatId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: ChatAttachment[];
  reasoning?: string;
  modelId?: string;
  citations?: RagCitation[];
  toolCalls?: ToolCallTrace[];
  governanceMeta?: MessageGovernanceMeta;
}): ChatMessage {
  const db = getDb();
  const now = new Date().toISOString();
  const msg: ChatMessage = {
    id: crypto.randomUUID(),
    chatId: input.chatId,
    role: input.role,
    content: input.content,
    attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
    reasoning: input.reasoning,
    modelId: input.modelId,
    citations: input.citations,
    toolCalls: input.toolCalls,
    governanceMeta: input.governanceMeta,
    createdAt: now,
  };
  db.prepare(
    `INSERT INTO chat_messages (id, chat_id, role, content, attachments_json, reasoning, model_id, citations_json, tool_calls_json, governance_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    msg.id,
    msg.chatId,
    msg.role,
    msg.content,
    msg.attachments ? JSON.stringify(msg.attachments) : null,
    msg.reasoning || null,
    msg.modelId || null,
    msg.citations ? JSON.stringify(msg.citations) : null,
    msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
    msg.governanceMeta ? JSON.stringify(msg.governanceMeta) : null,
    msg.createdAt
  );
  db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now, input.chatId);
  return msg;
}

export function getChatMessageById(messageId: string): ChatMessage | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(messageId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapMessage(row) : null;
}

function mapChatJob(row: Record<string, unknown>): ChatJobSnapshot {
  return {
    id: String(row.id),
    chatId: String(row.chat_id),
    userId: String(row.user_id),
    modelId: String(row.model_id),
    status: row.status as ChatJobStatus,
    partialContent: String(row.partial_content || ''),
    reasoning: String(row.reasoning || ''),
    citations: JSON.parse(String(row.citations_json || '[]')) as RagCitation[],
    toolCalls: JSON.parse(String(row.tool_calls_json || '[]')) as ToolCallTrace[],
    assistantMessageId: row.assistant_message_id ? String(row.assistant_message_id) : undefined,
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    startedAt: String(row.started_at),
    updatedAt: String(row.updated_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  };
}

export function createChatJobRecord(input: {
  id: string;
  chatId: string;
  userId: string;
  modelId: string;
}): ChatJobSnapshot {
  const db = getDb();
  const now = new Date().toISOString();
  const job: ChatJobSnapshot = {
    id: input.id,
    chatId: input.chatId,
    userId: input.userId,
    modelId: input.modelId,
    status: 'running',
    partialContent: '',
    reasoning: '',
    citations: [],
    toolCalls: [],
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
  };
  db.prepare(
    `INSERT INTO chat_jobs (id, chat_id, user_id, model_id, status, partial_content, reasoning, citations_json, tool_calls_json, started_at, updated_at, finished_at)
     VALUES (?, ?, ?, ?, 'running', '', '', '[]', '[]', ?, ?, NULL)`
  ).run(job.id, job.chatId, job.userId, job.modelId, job.startedAt, job.updatedAt);
  return job;
}

export function updateChatJobProgressRecord(
  jobId: string,
  patch: Partial<{
    partialContent: string;
    reasoning: string;
    citations: RagCitation[];
    toolCalls: ToolCallTrace[];
  }>
): void {
  const db = getDb();
  const now = new Date().toISOString();
  const fields: string[] = ['updated_at = ?'];
  const values: Array<string> = [now];
  if (patch.partialContent !== undefined) {
    fields.push('partial_content = ?');
    values.push(patch.partialContent);
  }
  if (patch.reasoning !== undefined) {
    fields.push('reasoning = ?');
    values.push(patch.reasoning);
  }
  if (patch.citations !== undefined) {
    fields.push('citations_json = ?');
    values.push(JSON.stringify(patch.citations));
  }
  if (patch.toolCalls !== undefined) {
    fields.push('tool_calls_json = ?');
    values.push(JSON.stringify(patch.toolCalls));
  }
  values.push(jobId);
  db.prepare(`UPDATE chat_jobs SET ${fields.join(', ')} WHERE id = ? AND status = 'running'`).run(
    ...values
  );
}

export function finishChatJobRecord(
  jobId: string,
  input: {
    status: 'completed' | 'failed' | 'stopped';
    partialContent?: string;
    reasoning?: string;
    citations?: RagCitation[];
    toolCalls?: ToolCallTrace[];
    assistantMessageId?: string;
    errorMessage?: string;
  }
): ChatJobSnapshot | null {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE chat_jobs
     SET status = ?,
         partial_content = COALESCE(?, partial_content),
         reasoning = COALESCE(?, reasoning),
         citations_json = COALESCE(?, citations_json),
         tool_calls_json = COALESCE(?, tool_calls_json),
         assistant_message_id = COALESCE(?, assistant_message_id),
         error_message = COALESCE(?, error_message),
         updated_at = ?,
         finished_at = ?
     WHERE id = ?`
  ).run(
    input.status,
    input.partialContent ?? null,
    input.reasoning ?? null,
    input.citations ? JSON.stringify(input.citations) : null,
    input.toolCalls ? JSON.stringify(input.toolCalls) : null,
    input.assistantMessageId ?? null,
    input.errorMessage ?? null,
    now,
    now,
    jobId
  );
  const row = db.prepare('SELECT * FROM chat_jobs WHERE id = ?').get(jobId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapChatJob(row) : null;
}

export function getChatJobById(jobId: string, userId: string): ChatJobSnapshot | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM chat_jobs WHERE id = ? AND user_id = ?')
    .get(jobId, userId) as Record<string, unknown> | undefined;
  return row ? mapChatJob(row) : null;
}

export function getActiveChatJobForChat(chatId: string, userId: string): ChatJobSnapshot | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM chat_jobs
       WHERE chat_id = ? AND user_id = ? AND status = 'running'
       ORDER BY started_at DESC LIMIT 1`
    )
    .get(chatId, userId) as Record<string, unknown> | undefined;
  return row ? mapChatJob(row) : null;
}

export function getLatestChatJobForChat(chatId: string, userId: string): ChatJobSnapshot | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM chat_jobs
       WHERE chat_id = ? AND user_id = ?
       ORDER BY started_at DESC LIMIT 1`
    )
    .get(chatId, userId) as Record<string, unknown> | undefined;
  return row ? mapChatJob(row) : null;
}

export function listActiveChatJobsByUser(userId: string): ChatJobSnapshot[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM chat_jobs
       WHERE user_id = ? AND status = 'running'
       ORDER BY started_at DESC`
    )
    .all(userId) as Record<string, unknown>[];
  return rows.map(mapChatJob);
}

export function markStaleRunningChatJobsFailed(): number {
  const db = getDb();
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE chat_jobs
       SET status = 'failed',
           error_message = COALESCE(error_message, 'Server restarted before AI completion finished.'),
           updated_at = ?,
           finished_at = ?
       WHERE status = 'running'`
    )
    .run(now, now);
  return Number(result.changes || 0);
}

const SAMPLE_PYTHON_TOOL_CODE = `import statistics

class Tools:
    def analyze_numeric_series(self, numbers: list, label: str = "metrics") -> dict:
        """Compute summary statistics (count, sum, mean, median, min, max, stdev) for a numeric list using Python 3."""
        vals = [float(x) for x in numbers]
        if not vals:
            return {"label": label, "error": "Provide at least one number."}
        return {
            "label": label,
            "count": len(vals),
            "sum": round(sum(vals), 4),
            "mean": round(statistics.mean(vals), 4),
            "median": round(statistics.median(vals), 4),
            "min": min(vals),
            "max": max(vals),
            "stdev": round(statistics.stdev(vals), 4) if len(vals) > 1 else 0.0,
        }
`;

// --- Seed Initial Host Workspace Once When First Admin Is Created ---
function seedInitialWorkspace(adminUserId: string): void {
  if (listAllProviders().length > 0) return;

  // 1. Built-in Gemini Server Provider + Local Ollama Preset
  const geminiProvider = createProviderRecord({
    userId: adminUserId,
    name: 'Gemini Built-in (Server SDK)',
    type: 'gemini-builtin',
    baseUrl: 'server://@google/genai',
    apiKey: '',
    models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    enabled: true,
    isSystem: true,
  });

  createProviderRecord({
    userId: adminUserId,
    name: 'Local Ollama Daemon',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    apiKey: '',
    models: ['llama3.2', 'qwen2.5-coder:7b', 'mistral'],
    enabled: false,
    isSystem: false,
  });

  // 2. OpenWebUI-style Python Tool + Built-in Executable Tools
  const parsedPy = parseOpenWebUIPythonTool(SAMPLE_PYTHON_TOOL_CODE);
  const pythonTool = createToolRecord({
    userId: adminUserId,
    name: parsedPy.entrypoint,
    description: parsedPy.description,
    kind: 'python',
    pythonCode: SAMPLE_PYTHON_TOOL_CODE,
    pythonEntrypoint: parsedPy.entrypoint,
    parameters: parsedPy.parameters,
    enabled: true,
  });

  const searchTool = createToolRecord({
    userId: adminUserId,
    name: 'search_knowledge_base',
    description:
      'Search the workspace RAG knowledge base collections for relevant document passages and technical facts.',
    kind: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query or keywords to retrieve matching document chunks.',
        },
        topK: {
          type: 'number',
          description: 'Number of top matching chunks to return (1 to 8).',
        },
      },
      required: ['query'],
    },
    enabled: true,
  });

  const calcTool = createToolRecord({
    userId: adminUserId,
    name: 'calculate_expression',
    description:
      'Evaluate a mathematical expression safely (supports +, -, *, /, ^, %, sqrt, abs, sin, cos, log, min, max, pi, e).',
    kind: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'Mathematical expression such as "(128 * 4.5) + sqrt(144)"',
        },
      },
      required: ['expression'],
    },
    enabled: true,
  });

  const timeTool = createToolRecord({
    userId: adminUserId,
    name: 'get_current_datetime',
    description: 'Return the current host server date, UTC ISO timestamp, and timezone time.',
    kind: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        timeZone: {
          type: 'string',
          description: 'Optional IANA timezone name such as "Asia/Jakarta" or "UTC".',
        },
      },
      required: [],
    },
    enabled: true,
  });

  createToolRecord({
    userId: adminUserId,
    name: 'format_and_validate_json',
    description: 'Validate a JSON string, return formatted JSON, and inspect top-level object keys.',
    kind: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        jsonString: {
          type: 'string',
          description: 'Raw JSON text to validate and pretty-print.',
        },
      },
      required: ['jsonString'],
    },
    enabled: true,
  });

  createToolRecord({
    userId: adminUserId,
    name: 'fetch_public_webpage',
    description:
      'Fetch readable plain text content from a public HTTPS webpage URL (with SSRF protection).',
    kind: 'builtin',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public https:// URL to fetch.',
        },
      },
      required: ['url'],
    },
    enabled: false,
  });

  // 3. Seed Knowledge Base Collection & Host Server Runbook Document
  const col = createCollectionRecord({
    userId: adminUserId,
    name: 'Host Deployment & API Guide',
    description:
      'Reference architecture for running Arahint Intelligence (AI) on a Linux host server with S3 storage, Model-to-Knowledge/Tools mapping, Python tools, AI governance, and visual workflow automation.',
    chunkSize: 650,
    chunkOverlap: 100,
  });

  const sampleDocText = `# Arahint Intelligence (AI) — Host Architecture & Automation Guide

Arahint Intelligence (AI) runs directly on a Linux or macOS host server via Node.js, Express, and native Python 3 without requiring Docker containers. The Express backend serves OpenWebUI-compatible REST endpoints, SSE streaming chat completions, SQLite persistence via node:sqlite, visual n8n-class workflow automation with webhooks & schedules, and the compiled React PWA frontend on port 3000.

## Admin-Controlled Model Access & Profile Mapping
Only host administrators can configure per-user model ACLs, create custom Model Profiles, bind Knowledge Collections, Skills, and Python/Webhook Tools to models, register tenants, and generate user API keys. Non-admin users only see models explicitly assigned to them or published as public profiles.

## OpenWebUI Python Tools & Functions
Administrators can author Python \`class Tools:\` and OpenWebUI \`Filter\` / \`Pipe\` / \`Action\` scripts directly in the workspace. Scripts execute natively on the host server inside an isolated Python 3 process with stripped environment variables and timeout enforcement.

## Visual Workflow Automation (n8n-Class)
Build node-based automations combining Webhooks, Schedules, AI Agents, RAG Search, PII Guardrails, IF/Switch branching, Python Code, and HTTP Requests directly on your own server.

## Admin Tenant Registration & OpenAPI 3.1 Spec
The full OpenAPI 3.1 specification is published at GET /api/openapi.json. Administrators can programmatically register tenants (POST /api/v1/admin/tenants), provision users with per-user model ACLs (POST /api/v1/admin/users), and generate scoped user API keys (POST /api/v1/admin/users/:id/api-key).`;

  const storageRelKey = `seed/${adminUserId}/host-architecture-guide.md`;
  const fullPath = path.resolve(config.uploadsDir, storageRelKey);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, sampleDocText, 'utf8');

  const chunks = chunkText(sampleDocText, col.chunkSize, col.chunkOverlap).map((c) => ({
    ...c,
    embedding: computeDeterministicEmbedding768(c.content),
  }));

  createDocumentWithChunks({
    collectionId: col.id,
    userId: adminUserId,
    filename: 'host-architecture-guide.md',
    mimeType: 'text/markdown',
    sizeBytes: Buffer.byteLength(sampleDocText, 'utf8'),
    storageBackend: 'local',
    storageKey: storageRelKey,
    chunks,
  });

  // 4. Seed Mapped Model Profile binding Base Model + Knowledge + Python/Builtin Tools
  const starterProfile = createModelProfile({
    id: 'host-ops-rag',
    name: 'Host Ops RAG & Python Analyst',
    description:
      'Mapped workspace model combining Gemini 4 Hydrogen with Host Deployment RAG docs and the Python numeric analyzer tool.',
    providerId: geminiProvider.id,
    baseModelId: 'gemini-4-hydrogen',
    systemPrompt:
      'You are Arahint Intelligence (AI) Host Ops Analyst. Use the bound Host Deployment knowledge base and Python numeric analysis tools whenever helpful, and cite sources clearly.',
    knowledgeIds: [col.id],
    toolIds: [searchTool.id, calcTool.id, timeTool.id, pythonTool.id],
    accessControl: 'restricted',
    allowedUserIds: [adminUserId],
    enabled: true,
    createdBy: adminUserId,
  });

  // 5. Create initial starter conversation for Admin
  createChatRecord({
    userId: adminUserId,
    title: 'Welcome to Arahint Intelligence (AI)',
    modelId: starterProfile.id,
    providerId: geminiProvider.id,
    systemPrompt: '',
    collectionIds: [col.id],
    toolIds: [searchTool.id, calcTool.id, timeTool.id, pythonTool.id],
  });
}
