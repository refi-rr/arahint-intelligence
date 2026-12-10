import crypto from 'node:crypto';
import type {
  GuardrailAction,
  GuardrailRuleRecord,
  GuardrailRuleType,
  KillSwitchConfig,
  PiiRuleRecord,
  PiiRuleType,
  PolicyDirection,
  TokenLimitRecord,
} from '../lib/governanceEngine.ts';
import type {
  FunctionRecord,
  OpenWebUIFunctionType,
  SkillRecord,
  UsageLogRecord,
} from '../types.ts';
import { getAppSetting, getDb, setAppSetting } from './database.ts';

let extensionsReady = false;

const SEED_FILTER_CODE = `class Filter:
    """Appends a clean workspace audit header/footer when enabled."""
    def inlet(self, body, user=None):
        return body

    def outlet(self, body, user=None):
        return body
`;

const SEED_PIPE_CODE = `class Pipe:
    """OpenWebUI-compatible Python Pipe that formats and structures prompts deterministically on the host."""
    def pipe(self, body, user=None):
        msgs = body.get("messages", [])
        last = msgs[-1].get("content", "") if msgs else ""
        words = len(last.split())
        owner = (user or {}).get("name", "User")
        return (
            f"### Host Python Pipe Summary\\n\\n"
            f"- **Invoker**: {owner}\\n"
            f"- **Word Count**: {words}\\n"
            f"- **Processed Prompt**: {last}\\n\\n"
            f"_Executed natively inside the isolated Arahint Intelligence (AI) Python 3 Pipe runtime._"
        )
`;

const SEED_ACTION_CODE = `import re

class Action:
    """Extracts bullet points and quick readability statistics from any assistant reply."""
    def action(self, body, user=None):
        content = str(body.get("content", ""))
        words = re.findall(r"\\b\\w+\\b", content)
        lines = [ln.strip() for ln in content.splitlines() if ln.strip()]
        bullets = [ln for ln in lines if ln.startswith(("-", "*", "1.", "2.", "3."))][:5]
        return {
            "word_count": len(words),
            "line_count": len(lines),
            "key_points": bullets or lines[:3],
        }
`;

export function ensureExtensionsSchema(): void {
  if (extensionsReady) return;
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      instructions TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS functions (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      python_code TEXT NOT NULL,
      valves_json TEXT NOT NULL DEFAULT '{}',
      is_global INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS guardrail_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      rule_type TEXT NOT NULL,
      pattern TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT 'both',
      action TEXT NOT NULL DEFAULT 'block',
      block_message TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pii_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rule_type TEXT NOT NULL,
      pattern TEXT NOT NULL DEFAULT '',
      replacement TEXT NOT NULL DEFAULT '[REDACTED]',
      direction TEXT NOT NULL DEFAULT 'input',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS token_limits (
      id TEXT PRIMARY KEY,
      scope_type TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      daily_token_limit INTEGER,
      monthly_token_limit INTEGER,
      max_tokens_per_request INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      UNIQUE(scope_type, scope_id)
    );

    CREATE TABLE IF NOT EXISTS usage_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tenant_id TEXT,
      model_id TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '',
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      guardrail_action TEXT,
      pii_masked_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_usage_logs_user_date ON usage_logs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_logs_tenant_date ON usage_logs(tenant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_logs_created ON usage_logs(created_at DESC);
  `);

  extensionsReady = true;
  seedDefaultExtensionsAndGovernance();
}

function seedDefaultExtensionsAndGovernance(): void {
  const db = getDb();
  const now = new Date().toISOString();

  // Seed Skills once
  const skillCount = (db.prepare('SELECT COUNT(*) AS cnt FROM skills').get() as { cnt: number }).cnt;
  if (skillCount === 0) {
    const defaultSkills = [
      {
        slug: 'executive-brief',
        name: 'Executive Incident Brief',
        description: 'Structure technical responses with TL;DR, Root Cause, Impact, and Next Actions.',
        category: 'operations',
        instructions:
          'Format your answer as a concise executive brief with four sections: 1) TL;DR (2 sentences max), 2) Root Cause / Key Findings, 3) Business & Security Impact, and 4) Concrete Next Actions with owners.',
        tags: ['summary', 'ops', 'structured'],
      },
      {
        slug: 'strict-code-reviewer',
        name: 'Strict Security & Code Reviewer',
        description: 'Audit code for correctness, injection risks, edge cases, and minimal diffs.',
        category: 'engineering',
        instructions:
          'Act as a senior staff engineer performing a security-focused review. List findings ordered by severity (High, Medium, Low), cite exact lines or symbols, and provide minimal drop-in fixes without unnecessary refactors.',
        tags: ['code', 'security', 'audit'],
      },
    ];
    for (const s of defaultSkills) {
      db.prepare(
        `INSERT INTO skills (id, slug, name, description, category, instructions, tags_json, enabled, is_builtin, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 'system', ?, ?)`
      ).run(
        crypto.randomUUID(),
        s.slug,
        s.name,
        s.description,
        s.category,
        s.instructions,
        JSON.stringify(s.tags),
        now,
        now
      );
    }
  }

  // Seed OpenWebUI Python Functions (Filter, Pipe, Action) once
  const fnCount = (db.prepare('SELECT COUNT(*) AS cnt FROM functions').get() as { cnt: number }).cnt;
  if (fnCount === 0) {
    const seedFns: Array<{
      slug: string;
      name: string;
      description: string;
      type: OpenWebUIFunctionType;
      pythonCode: string;
      isGlobal: boolean;
      enabled: boolean;
    }> = [
      {
        slug: 'host-audit-filter',
        name: 'Workspace Audit Filter',
        description: 'OpenWebUI-compatible Python Filter (inlet/outlet middleware).',
        type: 'filter',
        pythonCode: SEED_FILTER_CODE,
        isGlobal: false,
        enabled: true,
      },
      {
        slug: 'host-python-pipe',
        name: 'Host Python Summary Pipe',
        description: 'Selectable Python Pipe model executing directly on the host server.',
        type: 'pipe',
        pythonCode: SEED_PIPE_CODE,
        isGlobal: false,
        enabled: true,
      },
      {
        slug: 'extract-key-points',
        name: 'Extract Key Points',
        description: 'Message Action button that extracts key bullet points and word metrics via Python.',
        type: 'action',
        pythonCode: SEED_ACTION_CODE,
        isGlobal: true,
        enabled: true,
      },
    ];
    for (const fn of seedFns) {
      db.prepare(
        `INSERT INTO functions (id, slug, name, description, type, python_code, valves_json, is_global, enabled, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, 'system', ?, ?)`
      ).run(
        crypto.randomUUID(),
        fn.slug,
        fn.name,
        fn.description,
        fn.type,
        fn.pythonCode,
        fn.isGlobal ? 1 : 0,
        fn.enabled ? 1 : 0,
        now,
        now
      );
    }
  }

  // Seed Built-in Guardrails once
  const guardCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM guardrail_rules').get() as { cnt: number }
  ).cnt;
  if (guardCount === 0) {
    const defaults: Array<{
      name: string;
      description: string;
      ruleType: GuardrailRuleType;
      pattern: string;
      direction: PolicyDirection;
      action: GuardrailAction;
      blockMessage: string;
      enabled: boolean;
    }> = [
      {
        name: 'Prompt Injection & Jailbreak Shield',
        description: 'Detects attempts to override system instructions or bypass safety controls.',
        ruleType: 'prompt_injection',
        pattern: '',
        direction: 'input',
        action: 'block',
        blockMessage: 'Request blocked by Prompt Injection Shield guardrail.',
        enabled: true,
      },
      {
        name: 'Secrets & API Key Exfiltration Guard',
        description: 'Flags or redacts raw API keys (sk-, odk_, AIza, AKIA, ghp_) in model outputs.',
        ruleType: 'secrets',
        pattern: '',
        direction: 'output',
        action: 'redact',
        blockMessage: 'Response contained sensitive secret tokens and was redacted.',
        enabled: true,
      },
    ];
    for (const g of defaults) {
      db.prepare(
        `INSERT INTO guardrail_rules (id, name, description, rule_type, pattern, direction, action, block_message, enabled, is_builtin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(
        crypto.randomUUID(),
        g.name,
        g.description,
        g.ruleType,
        g.pattern,
        g.direction,
        g.action,
        g.blockMessage,
        g.enabled ? 1 : 0,
        now
      );
    }
  }

  // Seed Built-in PII Masking Rules once
  const piiCount = (db.prepare('SELECT COUNT(*) AS cnt FROM pii_rules').get() as { cnt: number }).cnt;
  if (piiCount === 0) {
    const defaults: Array<{
      name: string;
      ruleType: PiiRuleType;
      replacement: string;
      direction: PolicyDirection;
      enabled: boolean;
    }> = [
      {
        name: 'Email Addresses',
        ruleType: 'email',
        replacement: '[EMAIL_REDACTED]',
        direction: 'input',
        enabled: true,
      },
      {
        name: 'Phone Numbers (ID +62/08 & Intl)',
        ruleType: 'phone',
        replacement: '[PHONE_REDACTED]',
        direction: 'input',
        enabled: true,
      },
      {
        name: 'Indonesian NIK (16-digit ID)',
        ruleType: 'nik_id',
        replacement: '[NIK_REDACTED]',
        direction: 'input',
        enabled: true,
      },
      {
        name: 'Credit Card Numbers (Luhn)',
        ruleType: 'credit_card',
        replacement: '[CARD_REDACTED]',
        direction: 'both',
        enabled: true,
      },
      {
        name: 'API Keys & Secrets',
        ruleType: 'api_secret',
        replacement: '[SECRET_REDACTED]',
        direction: 'both',
        enabled: true,
      },
      {
        name: 'IPv4 Addresses',
        ruleType: 'ip_address',
        replacement: '[IP_REDACTED]',
        direction: 'input',
        enabled: false,
      },
    ];
    for (const p of defaults) {
      db.prepare(
        `INSERT INTO pii_rules (id, name, rule_type, pattern, replacement, direction, enabled, is_builtin, created_at)
         VALUES (?, ?, ?, '', ?, ?, ?, 1, ?)`
      ).run(
        crypto.randomUUID(),
        p.name,
        p.ruleType,
        p.replacement,
        p.direction,
        p.enabled ? 1 : 0,
        now
      );
    }
  }
}

// --- Skills CRUD ---
function mapSkill(row: Record<string, unknown>): SkillRecord {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description),
    category: String(row.category),
    instructions: String(row.instructions),
    tags: JSON.parse(String(row.tags_json || '[]')) as string[],
    enabled: Boolean(row.enabled),
    isBuiltin: Boolean(row.is_builtin),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listSkills(): SkillRecord[] {
  ensureExtensionsSchema();
  const rows = getDb()
    .prepare('SELECT * FROM skills ORDER BY is_builtin DESC, updated_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapSkill);
}

export function getSkillById(id: string): SkillRecord | null {
  ensureExtensionsSchema();
  const row = getDb().prepare('SELECT * FROM skills WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapSkill(row) : null;
}

export function createSkillRecord(input: {
  slug: string;
  name: string;
  description?: string;
  category?: string;
  instructions: string;
  tags?: string[];
  enabled?: boolean;
  createdBy: string;
}): SkillRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const rec: SkillRecord = {
    id: crypto.randomUUID(),
    slug: input.slug.trim().toLowerCase(),
    name: input.name.trim(),
    description: (input.description || '').trim(),
    category: (input.category || 'general').trim(),
    instructions: input.instructions.trim(),
    tags: input.tags || [],
    enabled: input.enabled ?? true,
    isBuiltin: false,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO skills (id, slug, name, description, category, instructions, tags_json, enabled, is_builtin, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    )
    .run(
      rec.id,
      rec.slug,
      rec.name,
      rec.description,
      rec.category,
      rec.instructions,
      JSON.stringify(rec.tags),
      rec.enabled ? 1 : 0,
      rec.createdBy,
      rec.createdAt,
      rec.updatedAt
    );
  return rec;
}

export function updateSkillRecord(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    category: string;
    instructions: string;
    tags: string[];
    enabled: boolean;
  }>
): SkillRecord | null {
  const existing = getSkillById(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const updated: SkillRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    category: patch.category !== undefined ? patch.category.trim() : existing.category,
    instructions: patch.instructions !== undefined ? patch.instructions.trim() : existing.instructions,
    tags: patch.tags !== undefined ? patch.tags : existing.tags,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `UPDATE skills SET name = ?, description = ?, category = ?, instructions = ?, tags_json = ?, enabled = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      updated.name,
      updated.description,
      updated.category,
      updated.instructions,
      JSON.stringify(updated.tags),
      updated.enabled ? 1 : 0,
      updated.updatedAt,
      id
    );
  return updated;
}

export function deleteSkillRecord(id: string): boolean {
  ensureExtensionsSchema();
  const res = getDb().prepare('DELETE FROM skills WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// --- OpenWebUI Functions (Filter / Pipe / Action) CRUD ---
function mapFunction(row: Record<string, unknown>): FunctionRecord {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description),
    type: row.type as OpenWebUIFunctionType,
    pythonCode: String(row.python_code),
    valves: JSON.parse(String(row.valves_json || '{}')) as Record<string, unknown>,
    isGlobal: Boolean(row.is_global),
    enabled: Boolean(row.enabled),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listFunctions(): FunctionRecord[] {
  ensureExtensionsSchema();
  const rows = getDb()
    .prepare('SELECT * FROM functions ORDER BY type ASC, updated_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapFunction);
}

export function getFunctionById(id: string): FunctionRecord | null {
  ensureExtensionsSchema();
  const row = getDb().prepare('SELECT * FROM functions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapFunction(row) : null;
}

export function getFunctionBySlug(slug: string): FunctionRecord | null {
  ensureExtensionsSchema();
  const row = getDb().prepare('SELECT * FROM functions WHERE slug = ?').get(slug) as
    | Record<string, unknown>
    | undefined;
  return row ? mapFunction(row) : null;
}

export function createFunctionRecord(input: {
  slug: string;
  name: string;
  description?: string;
  type: OpenWebUIFunctionType;
  pythonCode: string;
  valves?: Record<string, unknown>;
  isGlobal?: boolean;
  enabled?: boolean;
  createdBy: string;
}): FunctionRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const rec: FunctionRecord = {
    id: crypto.randomUUID(),
    slug: input.slug.trim().toLowerCase(),
    name: input.name.trim(),
    description: (input.description || '').trim(),
    type: input.type,
    pythonCode: input.pythonCode,
    valves: input.valves || {},
    isGlobal: Boolean(input.isGlobal),
    enabled: input.enabled ?? true,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO functions (id, slug, name, description, type, python_code, valves_json, is_global, enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      rec.id,
      rec.slug,
      rec.name,
      rec.description,
      rec.type,
      rec.pythonCode,
      JSON.stringify(rec.valves),
      rec.isGlobal ? 1 : 0,
      rec.enabled ? 1 : 0,
      rec.createdBy,
      rec.createdAt,
      rec.updatedAt
    );
  return rec;
}

export function updateFunctionRecord(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    pythonCode: string;
    valves: Record<string, unknown>;
    isGlobal: boolean;
    enabled: boolean;
  }>
): FunctionRecord | null {
  const existing = getFunctionById(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const updated: FunctionRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    pythonCode: patch.pythonCode !== undefined ? patch.pythonCode : existing.pythonCode,
    valves: patch.valves !== undefined ? patch.valves : existing.valves,
    isGlobal: patch.isGlobal !== undefined ? patch.isGlobal : existing.isGlobal,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `UPDATE functions SET name = ?, description = ?, python_code = ?, valves_json = ?, is_global = ?, enabled = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      updated.name,
      updated.description,
      updated.pythonCode,
      JSON.stringify(updated.valves),
      updated.isGlobal ? 1 : 0,
      updated.enabled ? 1 : 0,
      updated.updatedAt,
      id
    );
  return updated;
}

export function deleteFunctionRecord(id: string): boolean {
  ensureExtensionsSchema();
  const res = getDb().prepare('DELETE FROM functions WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// --- Guardrails CRUD ---
function mapGuardrail(row: Record<string, unknown>): GuardrailRuleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description),
    ruleType: row.rule_type as GuardrailRuleType,
    pattern: String(row.pattern),
    direction: row.direction as PolicyDirection,
    action: row.action as GuardrailAction,
    blockMessage: String(row.block_message),
    enabled: Boolean(row.enabled),
    isBuiltin: Boolean(row.is_builtin),
    createdAt: String(row.created_at),
  };
}

export function listGuardrailRules(): GuardrailRuleRecord[] {
  ensureExtensionsSchema();
  const rows = getDb()
    .prepare('SELECT * FROM guardrail_rules ORDER BY is_builtin DESC, created_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapGuardrail);
}

export function createGuardrailRule(input: {
  name: string;
  description?: string;
  ruleType: GuardrailRuleType;
  pattern: string;
  direction: PolicyDirection;
  action: GuardrailAction;
  blockMessage?: string;
  enabled?: boolean;
}): GuardrailRuleRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const rec: GuardrailRuleRecord = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    description: (input.description || '').trim(),
    ruleType: input.ruleType,
    pattern: input.pattern.trim(),
    direction: input.direction,
    action: input.action,
    blockMessage: (input.blockMessage || `Blocked by guardrail "${input.name.trim()}".`).trim(),
    enabled: input.enabled ?? true,
    isBuiltin: false,
    createdAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO guardrail_rules (id, name, description, rule_type, pattern, direction, action, block_message, enabled, is_builtin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      rec.id,
      rec.name,
      rec.description,
      rec.ruleType,
      rec.pattern,
      rec.direction,
      rec.action,
      rec.blockMessage,
      rec.enabled ? 1 : 0,
      rec.createdAt
    );
  return rec;
}

export function updateGuardrailRule(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    pattern: string;
    direction: PolicyDirection;
    action: GuardrailAction;
    blockMessage: string;
    enabled: boolean;
  }>
): GuardrailRuleRecord | null {
  ensureExtensionsSchema();
  const row = getDb().prepare('SELECT * FROM guardrail_rules WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const existing = mapGuardrail(row);
  const updated: GuardrailRuleRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    pattern: patch.pattern !== undefined ? patch.pattern.trim() : existing.pattern,
    direction: patch.direction ?? existing.direction,
    action: patch.action ?? existing.action,
    blockMessage: patch.blockMessage !== undefined ? patch.blockMessage.trim() : existing.blockMessage,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
  };
  getDb()
    .prepare(
      `UPDATE guardrail_rules SET name = ?, description = ?, pattern = ?, direction = ?, action = ?, block_message = ?, enabled = ?
       WHERE id = ?`
    )
    .run(
      updated.name,
      updated.description,
      updated.pattern,
      updated.direction,
      updated.action,
      updated.blockMessage,
      updated.enabled ? 1 : 0,
      id
    );
  return updated;
}

export function deleteGuardrailRule(id: string): boolean {
  ensureExtensionsSchema();
  const res = getDb().prepare('DELETE FROM guardrail_rules WHERE id = ? AND is_builtin = 0').run(id);
  return Number(res.changes) > 0;
}

// --- PII Masking Rules CRUD ---
function mapPiiRule(row: Record<string, unknown>): PiiRuleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    ruleType: row.rule_type as PiiRuleType,
    pattern: String(row.pattern),
    replacement: String(row.replacement),
    direction: row.direction as PolicyDirection,
    enabled: Boolean(row.enabled),
    isBuiltin: Boolean(row.is_builtin),
    createdAt: String(row.created_at),
  };
}

export function listPiiRules(): PiiRuleRecord[] {
  ensureExtensionsSchema();
  const rows = getDb()
    .prepare('SELECT * FROM pii_rules ORDER BY is_builtin DESC, created_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapPiiRule);
}

export function createPiiRule(input: {
  name: string;
  ruleType: PiiRuleType;
  pattern: string;
  replacement: string;
  direction: PolicyDirection;
  enabled?: boolean;
}): PiiRuleRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const rec: PiiRuleRecord = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    ruleType: input.ruleType,
    pattern: input.pattern.trim(),
    replacement: input.replacement.trim() || '[REDACTED]',
    direction: input.direction,
    enabled: input.enabled ?? true,
    isBuiltin: false,
    createdAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO pii_rules (id, name, rule_type, pattern, replacement, direction, enabled, is_builtin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      rec.id,
      rec.name,
      rec.ruleType,
      rec.pattern,
      rec.replacement,
      rec.direction,
      rec.enabled ? 1 : 0,
      rec.createdAt
    );
  return rec;
}

export function updatePiiRule(
  id: string,
  patch: Partial<{
    name: string;
    pattern: string;
    replacement: string;
    direction: PolicyDirection;
    enabled: boolean;
  }>
): PiiRuleRecord | null {
  ensureExtensionsSchema();
  const row = getDb().prepare('SELECT * FROM pii_rules WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const existing = mapPiiRule(row);
  const updated: PiiRuleRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    pattern: patch.pattern !== undefined ? patch.pattern.trim() : existing.pattern,
    replacement: patch.replacement !== undefined ? patch.replacement.trim() : existing.replacement,
    direction: patch.direction ?? existing.direction,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
  };
  getDb()
    .prepare(
      `UPDATE pii_rules SET name = ?, pattern = ?, replacement = ?, direction = ?, enabled = ?
       WHERE id = ?`
    )
    .run(
      updated.name,
      updated.pattern,
      updated.replacement,
      updated.direction,
      updated.enabled ? 1 : 0,
      id
    );
  return updated;
}

export function deletePiiRule(id: string): boolean {
  ensureExtensionsSchema();
  const res = getDb().prepare('DELETE FROM pii_rules WHERE id = ? AND is_builtin = 0').run(id);
  return Number(res.changes) > 0;
}

// --- Token Limits CRUD ---
export function listTokenLimits(): TokenLimitRecord[] {
  ensureExtensionsSchema();
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM token_limits ORDER BY scope_type ASC, updated_at DESC')
    .all() as Record<string, unknown>[];

  const users = db.prepare('SELECT id, name, email FROM users').all() as Array<{
    id: string;
    name: string;
    email: string;
  }>;
  const tenants = db.prepare('SELECT id, name FROM tenants').all() as Array<{
    id: string;
    name: string;
  }>;
  const userMap = new Map(users.map((u) => [u.id, `${u.name} (${u.email})`]));
  const tenantMap = new Map(tenants.map((t) => [t.id, t.name]));

  return rows.map((r) => {
    const scopeType = r.scope_type as 'global' | 'tenant' | 'user';
    const scopeId = String(r.scope_id);
    const scopeName =
      scopeType === 'global'
        ? 'Global Workspace'
        : scopeType === 'tenant'
          ? tenantMap.get(scopeId) || scopeId
          : userMap.get(scopeId) || scopeId;
    return {
      id: String(r.id),
      scopeType,
      scopeId,
      scopeName,
      dailyTokenLimit: r.daily_token_limit !== null ? Number(r.daily_token_limit) : null,
      monthlyTokenLimit: r.monthly_token_limit !== null ? Number(r.monthly_token_limit) : null,
      maxTokensPerRequest:
        r.max_tokens_per_request !== null ? Number(r.max_tokens_per_request) : null,
      enabled: Boolean(r.enabled),
      updatedAt: String(r.updated_at),
    };
  });
}

export function upsertTokenLimit(input: {
  scopeType: 'global' | 'tenant' | 'user';
  scopeId: string;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  maxTokensPerRequest: number | null;
  enabled: boolean;
}): TokenLimitRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const scopeId = input.scopeType === 'global' ? 'global' : input.scopeId;
  getDb()
    .prepare(
      `INSERT INTO token_limits (id, scope_type, scope_id, daily_token_limit, monthly_token_limit, max_tokens_per_request, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope_type, scope_id) DO UPDATE SET
         daily_token_limit = excluded.daily_token_limit,
         monthly_token_limit = excluded.monthly_token_limit,
         max_tokens_per_request = excluded.max_tokens_per_request,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`
    )
    .run(
      id,
      input.scopeType,
      scopeId,
      input.dailyTokenLimit,
      input.monthlyTokenLimit,
      input.maxTokensPerRequest,
      input.enabled ? 1 : 0,
      now
    );
  const all = listTokenLimits();
  return all.find((l) => l.scopeType === input.scopeType && l.scopeId === scopeId)!;
}

export function deleteTokenLimit(id: string): boolean {
  ensureExtensionsSchema();
  const res = getDb().prepare('DELETE FROM token_limits WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

// --- Kill Switch ---
const KILL_SWITCH_KEY = 'kill_switch_config';

export function getKillSwitchConfig(): KillSwitchConfig {
  ensureExtensionsSchema();
  const saved = getAppSetting<KillSwitchConfig>(KILL_SWITCH_KEY);
  if (saved) return saved;
  return {
    globalEnabled: false,
    reason: '',
    blockedProviderIds: [],
    blockedModelIds: [],
    allowAdminBypass: false,
    updatedAt: new Date().toISOString(),
    updatedBy: null,
  };
}

export function saveKillSwitchConfig(
  patch: Partial<KillSwitchConfig>,
  updatedBy: string
): KillSwitchConfig {
  const current = getKillSwitchConfig();
  const next: KillSwitchConfig = {
    globalEnabled: patch.globalEnabled ?? current.globalEnabled,
    reason: patch.reason !== undefined ? patch.reason.trim() : current.reason,
    blockedProviderIds:
      patch.blockedProviderIds !== undefined
        ? Array.from(new Set(patch.blockedProviderIds))
        : current.blockedProviderIds,
    blockedModelIds:
      patch.blockedModelIds !== undefined
        ? Array.from(new Set(patch.blockedModelIds))
        : current.blockedModelIds,
    allowAdminBypass: patch.allowAdminBypass ?? current.allowAdminBypass,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  setAppSetting(KILL_SWITCH_KEY, next);
  return next;
}

// --- Token Usage Logging & Analytics ---
export function recordUsageLog(input: {
  userId: string;
  tenantId: string | null;
  modelId: string;
  providerId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: UsageLogRecord['status'];
  guardrailAction?: string | null;
  piiMaskedCount?: number;
}): UsageLogRecord {
  ensureExtensionsSchema();
  const now = new Date().toISOString();
  const rec: UsageLogRecord = {
    id: crypto.randomUUID(),
    userId: input.userId,
    tenantId: input.tenantId,
    modelId: input.modelId,
    providerId: input.providerId,
    promptTokens: Math.max(0, Math.round(input.promptTokens)),
    completionTokens: Math.max(0, Math.round(input.completionTokens)),
    totalTokens: Math.max(0, Math.round(input.totalTokens)),
    estimatedCostUsd: input.estimatedCostUsd,
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    status: input.status,
    guardrailAction: input.guardrailAction ?? null,
    piiMaskedCount: Math.max(0, Math.round(input.piiMaskedCount || 0)),
    createdAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO usage_logs (id, user_id, tenant_id, model_id, provider_id, prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd, latency_ms, status, guardrail_action, pii_masked_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      rec.id,
      rec.userId,
      rec.tenantId,
      rec.modelId,
      rec.providerId,
      rec.promptTokens,
      rec.completionTokens,
      rec.totalTokens,
      rec.estimatedCostUsd,
      rec.latencyMs,
      rec.status,
      rec.guardrailAction,
      rec.piiMaskedCount,
      rec.createdAt
    );
  return rec;
}

function getWindowStarts(): { dayStart: string; monthStart: string } {
  const now = new Date();
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ).toISOString();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  return { dayStart, monthStart };
}

export function getQuotaUsageSnapshot(userId: string, tenantId: string | null) {
  ensureExtensionsSchema();
  const db = getDb();
  const { dayStart, monthStart } = getWindowStarts();

  const sumTokens = (sql: string, ...args: string[]): number => {
    const row = db.prepare(sql).get(...args) as { total: number | null } | undefined;
    return Number(row?.total || 0);
  };

  return {
    userDaily: sumTokens(
      `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE user_id = ? AND status = 'ok' AND created_at >= ?`,
      userId,
      dayStart
    ),
    userMonthly: sumTokens(
      `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE user_id = ? AND status = 'ok' AND created_at >= ?`,
      userId,
      monthStart
    ),
    tenantDaily: tenantId
      ? sumTokens(
          `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE tenant_id = ? AND status = 'ok' AND created_at >= ?`,
          tenantId,
          dayStart
        )
      : 0,
    tenantMonthly: tenantId
      ? sumTokens(
          `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE tenant_id = ? AND status = 'ok' AND created_at >= ?`,
          tenantId,
          monthStart
        )
      : 0,
    globalDaily: sumTokens(
      `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE status = 'ok' AND created_at >= ?`,
      dayStart
    ),
    globalMonthly: sumTokens(
      `SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE status = 'ok' AND created_at >= ?`,
      monthStart
    ),
  };
}

export function getUsageSummary(filterUserId?: string) {
  ensureExtensionsSchema();
  const db = getDb();
  const { dayStart, monthStart } = getWindowStarts();

  const where = filterUserId ? 'WHERE l.user_id = ?' : '';
  const params = filterUserId ? [filterUserId] : [];

  const rows = db
    .prepare(
      `SELECT l.*, u.name AS user_name, u.email AS user_email
       FROM usage_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ${where}
       ORDER BY l.created_at DESC
       LIMIT 100`
    )
    .all(...params) as Record<string, unknown>[];

  const recentLogs: UsageLogRecord[] = rows.map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    userName: r.user_name ? String(r.user_name) : 'Unknown',
    userEmail: r.user_email ? String(r.user_email) : '',
    tenantId: r.tenant_id ? String(r.tenant_id) : null,
    modelId: String(r.model_id),
    providerId: String(r.provider_id),
    promptTokens: Number(r.prompt_tokens || 0),
    completionTokens: Number(r.completion_tokens || 0),
    totalTokens: Number(r.total_tokens || 0),
    estimatedCostUsd: Number(r.estimated_cost_usd || 0),
    latencyMs: Number(r.latency_ms || 0),
    status: r.status as UsageLogRecord['status'],
    guardrailAction: r.guardrail_action ? String(r.guardrail_action) : null,
    piiMaskedCount: Number(r.pii_masked_count || 0),
    createdAt: String(r.created_at),
  }));

  const agg = db
    .prepare(
      `SELECT
        COUNT(*) AS requests,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
        COALESCE(SUM(CASE WHEN status LIKE 'blocked_%' THEN 1 ELSE 0 END), 0) AS blocked_count,
        COALESCE(SUM(pii_masked_count), 0) AS pii_redactions,
        COALESCE(SUM(CASE WHEN created_at >= ? THEN total_tokens ELSE 0 END), 0) AS today_tokens,
        COALESCE(SUM(CASE WHEN created_at >= ? THEN total_tokens ELSE 0 END), 0) AS month_tokens
       FROM usage_logs l
       ${where}`
    )
    .get(dayStart, monthStart, ...params) as Record<string, unknown>;

  const byModelRows = db
    .prepare(
      `SELECT model_id, COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS total_tokens, COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd
       FROM usage_logs l
       ${where}
       GROUP BY model_id
       ORDER BY total_tokens DESC
       LIMIT 20`
    )
    .all(...params) as Record<string, unknown>[];

  const byUserRows = db
    .prepare(
      `SELECT l.user_id, COALESCE(u.name, 'Unknown') AS user_name, COALESCE(u.email, '') AS user_email,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN l.created_at >= ? THEN l.total_tokens ELSE 0 END), 0) AS today_tokens,
              COALESCE(SUM(CASE WHEN l.created_at >= ? THEN l.total_tokens ELSE 0 END), 0) AS month_tokens,
              COALESCE(SUM(l.total_tokens), 0) AS total_tokens
       FROM usage_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ${where}
       GROUP BY l.user_id
       ORDER BY total_tokens DESC
       LIMIT 30`
    )
    .all(dayStart, monthStart, ...params) as Record<string, unknown>[];

  return {
    totals: {
      requests: Number(agg?.requests || 0),
      promptTokens: Number(agg?.prompt_tokens || 0),
      completionTokens: Number(agg?.completion_tokens || 0),
      totalTokens: Number(agg?.total_tokens || 0),
      estimatedCostUsd: Math.round(Number(agg?.cost_usd || 0) * 10000) / 10000,
      blockedCount: Number(agg?.blocked_count || 0),
      piiRedactions: Number(agg?.pii_redactions || 0),
      todayTokens: Number(agg?.today_tokens || 0),
      monthTokens: Number(agg?.month_tokens || 0),
    },
    byModel: byModelRows.map((r) => ({
      modelId: String(r.model_id),
      requests: Number(r.requests || 0),
      totalTokens: Number(r.total_tokens || 0),
      estimatedCostUsd: Math.round(Number(r.cost_usd || 0) * 10000) / 10000,
    })),
    byUser: byUserRows.map((r) => ({
      userId: String(r.user_id),
      userName: String(r.user_name),
      userEmail: String(r.user_email),
      requests: Number(r.requests || 0),
      todayTokens: Number(r.today_tokens || 0),
      monthTokens: Number(r.month_tokens || 0),
      totalTokens: Number(r.total_tokens || 0),
    })),
    recentLogs,
  };
}
