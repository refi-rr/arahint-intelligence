import { Router } from 'express';
import { z } from 'zod';
import {
  createGuardrailRule,
  createPiiRule,
  deleteGuardrailRule,
  deletePiiRule,
  deleteTokenLimit,
  getKillSwitchConfig,
  getQuotaUsageSnapshot,
  getUsageSummary,
  listGuardrailRules,
  listPiiRules,
  listTokenLimits,
  saveKillSwitchConfig,
  updateGuardrailRule,
  updatePiiRule,
  upsertTokenLimit,
} from '../db/extensionsDb.ts';
import {
  applyPiiMasking,
  compileSafeRegex,
  evaluateGuardrails,
} from '../lib/governanceEngine.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';

export const governanceRouter = Router();

// --- Public-to-authenticated status (Kill Switch banner + user's own quota snapshot) ---
governanceRouter.get('/status', requireAuth(), (req, res) => {
  const user = req.auth!.user;
  const killSwitch = getKillSwitchConfig();
  const usage = getQuotaUsageSnapshot(user.id, user.tenantId);
  const allLimits = listTokenLimits();
  const applicableLimits = allLimits.filter(
    (l) =>
      l.enabled &&
      (l.scopeType === 'global' ||
        (l.scopeType === 'tenant' && user.tenantId && l.scopeId === user.tenantId) ||
        (l.scopeType === 'user' && l.scopeId === user.id))
  );

  res.json({
    killSwitch,
    usage,
    applicableLimits,
  });
});

// --- Token Usage Monitoring ---
governanceRouter.get('/usage', requireAuth(), (req, res) => {
  const isAdmin = req.auth!.user.role === 'admin';
  const summary = getUsageSummary(isAdmin ? undefined : req.auth!.user.id);
  res.json(summary);
});

// --- Token Usage Limits ---
governanceRouter.get('/limits', requireAuth(), (req, res) => {
  const all = listTokenLimits();
  if (req.auth!.user.role === 'admin') {
    res.json({ limits: all });
    return;
  }
  const user = req.auth!.user;
  const visible = all.filter(
    (l) =>
      l.scopeType === 'global' ||
      (l.scopeType === 'tenant' && user.tenantId && l.scopeId === user.tenantId) ||
      (l.scopeType === 'user' && l.scopeId === user.id)
  );
  res.json({ limits: visible });
});

const upsertLimitSchema = z.object({
  scopeType: z.enum(['global', 'tenant', 'user']),
  scopeId: z.string().trim().min(1).default('global'),
  dailyTokenLimit: z.number().int().min(100).max(1_000_000_000).nullable().optional().default(null),
  monthlyTokenLimit: z.number().int().min(100).max(10_000_000_000).nullable().optional().default(null),
  maxTokensPerRequest: z.number().int().min(64).max(1_000_000).nullable().optional().default(null),
  enabled: z.boolean().optional().default(true),
});

governanceRouter.put('/limits', requireAuth(), requireAdmin, (req, res) => {
  const parsed = upsertLimitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid token limit rule.' });
    return;
  }
  if (
    parsed.data.dailyTokenLimit === null &&
    parsed.data.monthlyTokenLimit === null &&
    parsed.data.maxTokensPerRequest === null
  ) {
    res.status(400).json({
      error: 'Specify at least one limit (daily, monthly, or max tokens per request).',
    });
    return;
  }
  const limit = upsertTokenLimit(parsed.data);
  res.json({ limit });
});

governanceRouter.delete('/limits/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteTokenLimit(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Token limit not found.' });
    return;
  }
  res.json({ ok: true });
});

// --- Guardrails & Custom Guardrails ---
governanceRouter.get('/guardrails', requireAuth(), requireAdmin, (_req, res) => {
  res.json({ guardrails: listGuardrailRules() });
});

const createGuardrailSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional().default(''),
  ruleType: z.enum(['keyword', 'regex']),
  pattern: z.string().trim().min(1, 'Pattern or keywords are required').max(500),
  direction: z.enum(['input', 'output', 'both']).default('both'),
  action: z.enum(['block', 'redact', 'warn']).default('block'),
  blockMessage: z.string().trim().max(300).optional().default(''),
  enabled: z.boolean().optional().default(true),
});

governanceRouter.post('/guardrails', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createGuardrailSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid guardrail rule.' });
    return;
  }

  if (parsed.data.ruleType === 'regex' && !compileSafeRegex(parsed.data.pattern)) {
    res.status(400).json({
      error: 'Invalid or unsafe regular expression (nested quantifiers or syntax error).',
    });
    return;
  }

  const rule = createGuardrailRule(parsed.data);
  res.status(201).json({ guardrail: rule });
});

const updateGuardrailSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  pattern: z.string().trim().max(500).optional(),
  direction: z.enum(['input', 'output', 'both']).optional(),
  action: z.enum(['block', 'redact', 'warn']).optional(),
  blockMessage: z.string().trim().max(300).optional(),
  enabled: z.boolean().optional(),
});

governanceRouter.patch('/guardrails/:id', requireAuth(), requireAdmin, (req, res) => {
  const parsed = updateGuardrailSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid guardrail update.' });
    return;
  }
  const existing = listGuardrailRules().find((g) => g.id === String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Guardrail rule not found.' });
    return;
  }
  if (
    existing.ruleType === 'regex' &&
    parsed.data.pattern !== undefined &&
    !compileSafeRegex(parsed.data.pattern)
  ) {
    res.status(400).json({ error: 'Invalid or unsafe regular expression.' });
    return;
  }
  const updated = updateGuardrailRule(existing.id, parsed.data);
  res.json({ guardrail: updated });
});

governanceRouter.delete('/guardrails/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteGuardrailRule(String(req.params.id));
  if (!ok) {
    res.status(400).json({ error: 'Guardrail rule not found or built-in rule cannot be deleted.' });
    return;
  }
  res.json({ ok: true });
});

// --- PII Masking & Custom Masking ---
governanceRouter.get('/pii', requireAuth(), requireAdmin, (_req, res) => {
  res.json({ piiRules: listPiiRules() });
});

const createPiiSchema = z.object({
  name: z.string().trim().min(2).max(80),
  ruleType: z.enum(['custom_regex', 'custom_keyword']),
  pattern: z.string().trim().min(1, 'Pattern or keywords are required').max(500),
  replacement: z.string().trim().min(1).max(80).default('[REDACTED]'),
  direction: z.enum(['input', 'output', 'both']).default('both'),
  enabled: z.boolean().optional().default(true),
});

governanceRouter.post('/pii', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createPiiSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PII rule.' });
    return;
  }
  if (parsed.data.ruleType === 'custom_regex' && !compileSafeRegex(parsed.data.pattern)) {
    res.status(400).json({
      error: 'Invalid or unsafe regular expression (nested quantifiers or syntax error).',
    });
    return;
  }
  const rule = createPiiRule(parsed.data);
  res.status(201).json({ piiRule: rule });
});

const updatePiiSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  pattern: z.string().trim().max(500).optional(),
  replacement: z.string().trim().min(1).max(80).optional(),
  direction: z.enum(['input', 'output', 'both']).optional(),
  enabled: z.boolean().optional(),
});

governanceRouter.patch('/pii/:id', requireAuth(), requireAdmin, (req, res) => {
  const parsed = updatePiiSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PII update.' });
    return;
  }
  const existing = listPiiRules().find((p) => p.id === String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'PII masking rule not found.' });
    return;
  }
  if (
    existing.ruleType === 'custom_regex' &&
    parsed.data.pattern !== undefined &&
    !compileSafeRegex(parsed.data.pattern)
  ) {
    res.status(400).json({ error: 'Invalid or unsafe regular expression.' });
    return;
  }
  const updated = updatePiiRule(existing.id, parsed.data);
  res.json({ piiRule: updated });
});

governanceRouter.delete('/pii/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deletePiiRule(String(req.params.id));
  if (!ok) {
    res.status(400).json({ error: 'PII rule not found or built-in rule cannot be deleted.' });
    return;
  }
  res.json({ ok: true });
});

// --- Kill Switch ---
governanceRouter.get('/kill-switch', requireAuth(), requireAdmin, (_req, res) => {
  res.json({ killSwitch: getKillSwitchConfig() });
});

const killSwitchSchema = z.object({
  globalEnabled: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
  blockedProviderIds: z.array(z.string()).optional(),
  blockedModelIds: z.array(z.string()).optional(),
  allowAdminBypass: z.boolean().optional(),
});

governanceRouter.put('/kill-switch', requireAuth(), requireAdmin, (req, res) => {
  const parsed = killSwitchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid kill switch payload.' });
    return;
  }
  const killSwitch = saveKillSwitchConfig(parsed.data, req.auth!.user.email);
  res.json({ killSwitch });
});

// --- Live Policy Tester (PII Masking + Guardrails) ---
governanceRouter.post('/test-policy', requireAuth(), requireAdmin, (req, res) => {
  const schema = z.object({
    text: z.string().min(1, 'Sample text is required').max(12000),
    direction: z.enum(['input', 'output']).default('input'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid test input.' });
    return;
  }

  const piiResult = applyPiiMasking(parsed.data.text, listPiiRules(), parsed.data.direction);
  const guardrailResult = evaluateGuardrails(
    piiResult.maskedText,
    listGuardrailRules(),
    parsed.data.direction
  );

  res.json({
    originalText: parsed.data.text,
    direction: parsed.data.direction,
    pii: piiResult,
    guardrails: guardrailResult,
    finalText: guardrailResult.sanitizedText,
  });
});
