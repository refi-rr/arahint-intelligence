import { Router } from 'express';
import { z } from 'zod';
import {
  createProviderRecord,
  deleteProviderRecordAny,
  getProviderByIdAny,
  listAllProviders,
  updateProviderRecordAny,
} from '../db/database.ts';
import { normalizeProviderBaseUrl, parseModelIdsInput } from '../lib/providerUtils.ts';
import { validateSafeExternalUrl } from '../lib/toolEngine.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';
import { hasGeminiServerKey } from '../services/gemini.ts';
import { discoverProviderModels } from '../services/providers.ts';
import type { ProviderRecord, PublicProvider } from '../types.ts';

export const providersRouter = Router();

function toPublicProvider(p: ProviderRecord): PublicProvider {
  return {
    id: p.id,
    name: p.name,
    type: p.type,
    baseUrl: p.baseUrl,
    hasApiKey: p.type === 'gemini-builtin' ? hasGeminiServerKey() : Boolean(p.apiKey),
    models: p.models,
    enabled: p.enabled,
    isSystem: p.isSystem,
    createdAt: p.createdAt,
  };
}

const createProviderSchema = z.object({
  name: z.string().trim().min(2, 'Provider name is required').max(80),
  type: z.enum(['openai-compatible', 'ollama', 'anthropic', 'gemini']),
  baseUrl: z.string().trim().max(300).optional().default(''),
  apiKey: z.string().max(400).optional().default(''),
  models: z
    .union([z.array(z.string()), z.string()])
    .transform((v) => parseModelIdsInput(v))
    .refine((arr) => arr.length >= 1, 'At least one model ID is required'),
  enabled: z.boolean().optional().default(true),
});

const updateProviderSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  baseUrl: z.string().trim().max(300).optional(),
  apiKey: z.string().max(400).optional(),
  models: z
    .union([z.array(z.string()), z.string()])
    .transform((v) => parseModelIdsInput(v))
    .refine((arr) => arr.length >= 1, 'At least one model ID is required')
    .optional(),
  enabled: z.boolean().optional(),
});

const addModelsSchema = z.object({
  models: z
    .union([z.array(z.string()), z.string()])
    .transform((v) => parseModelIdsInput(v))
    .refine((arr) => arr.length >= 1, 'Provide at least one model ID'),
});

// Workspace AI backends (read requires models:read; write requires Admin)
providersRouter.get('/', requireAuth('models:read'), (_req, res) => {
  const providers = listAllProviders().map(toPublicProvider);
  res.json({ providers });
});

const discoverModelsSchema = z.object({
  type: z.enum(['openai-compatible', 'ollama', 'anthropic', 'gemini', 'gemini-builtin']),
  baseUrl: z.string().trim().max(300).optional().default(''),
  apiKey: z.string().max(400).optional().default(''),
  providerId: z.string().trim().optional(),
});

// Admin-only: Auto-detect available models from an endpoint URL (before or after saving)
providersRouter.post('/discover', requireAuth(), requireAdmin, async (req, res) => {
  const parsed = discoverModelsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid discovery input.' });
    return;
  }

  const existing = parsed.data.providerId ? getProviderByIdAny(parsed.data.providerId) : null;
  const effectiveType = existing ? existing.type : parsed.data.type;

  if (effectiveType === 'gemini-builtin') {
    const result = await discoverProviderModels(
      existing || {
        type: 'gemini-builtin',
        baseUrl: '',
        apiKey: '',
        models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      }
    );
    res.json(result);
    return;
  }

  const rawBaseUrl =
    parsed.data.baseUrl ||
    existing?.baseUrl ||
    (effectiveType === 'gemini'
      ? 'https://generativelanguage.googleapis.com'
      : effectiveType === 'anthropic'
        ? 'https://api.anthropic.com'
        : effectiveType === 'ollama'
          ? 'http://127.0.0.1:11434'
          : '');

  const normalizedUrl = normalizeProviderBaseUrl(rawBaseUrl);
  if (!normalizedUrl) {
    res.status(400).json({ error: 'Enter a valid Base Endpoint URL to detect models.' });
    return;
  }

  try {
    validateSafeExternalUrl(normalizedUrl, {
      allowLocalhostForOllama:
        effectiveType === 'ollama' ||
        effectiveType === 'openai-compatible' ||
        effectiveType === 'anthropic',
      requireHttps: effectiveType === 'gemini',
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider URL.' });
    return;
  }

  const effectiveKey = parsed.data.apiKey.trim() || existing?.apiKey || '';
  const result = await discoverProviderModels({
    type: effectiveType,
    baseUrl: normalizedUrl,
    apiKey: effectiveKey,
    models: existing?.models || [],
  });

  res.json(result);
});

providersRouter.post('/', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid provider input.' });
    return;
  }

  const rawBaseUrl =
    parsed.data.baseUrl ||
    (parsed.data.type === 'gemini'
      ? 'https://generativelanguage.googleapis.com'
      : parsed.data.type === 'anthropic'
        ? 'https://api.anthropic.com'
        : parsed.data.type === 'ollama'
          ? 'http://127.0.0.1:11434'
          : '');

  const normalizedUrl = normalizeProviderBaseUrl(rawBaseUrl);
  if (!normalizedUrl) {
    res.status(400).json({ error: 'Valid HTTP/HTTPS Base Endpoint URL is required.' });
    return;
  }

  try {
    validateSafeExternalUrl(normalizedUrl, {
      allowLocalhostForOllama:
        parsed.data.type === 'ollama' ||
        parsed.data.type === 'openai-compatible' ||
        parsed.data.type === 'anthropic',
      requireHttps: parsed.data.type === 'gemini',
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider URL.' });
    return;
  }

  const created = createProviderRecord({
    userId: req.auth!.user.id,
    name: parsed.data.name,
    type: parsed.data.type,
    baseUrl: normalizedUrl,
    apiKey: parsed.data.apiKey,
    models: parsed.data.models,
    enabled: parsed.data.enabled,
  });

  res.status(201).json({ provider: toPublicProvider(created) });
});

providersRouter.patch('/:id', requireAuth(), requireAdmin, (req, res) => {
  const existing = getProviderByIdAny(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Provider connection not found.' });
    return;
  }

  const parsed = updateProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.' });
    return;
  }

  if (existing.type === 'gemini-builtin') {
    const updated = updateProviderRecordAny(existing.id, {
      enabled: parsed.data.enabled,
      models: parsed.data.models,
    });
    res.json({ provider: toPublicProvider(updated!) });
    return;
  }

  const patch: Partial<{
    name: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
    enabled: boolean;
  }> = {
    name: parsed.data.name,
    models: parsed.data.models,
    enabled: parsed.data.enabled,
  };

  if (parsed.data.apiKey !== undefined && parsed.data.apiKey.trim().length > 0) {
    patch.apiKey = parsed.data.apiKey.trim();
  }

  if (parsed.data.baseUrl) {
    const normalizedUrl = normalizeProviderBaseUrl(parsed.data.baseUrl);
    try {
      validateSafeExternalUrl(normalizedUrl, {
        allowLocalhostForOllama:
          existing.type === 'ollama' ||
          existing.type === 'openai-compatible' ||
          existing.type === 'anthropic',
        requireHttps: existing.type === 'gemini',
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider URL.' });
      return;
    }
    patch.baseUrl = normalizedUrl;
  }

  const updated = updateProviderRecordAny(existing.id, patch);
  res.json({ provider: toPublicProvider(updated!) });
});

// Quick endpoint to append new model IDs to any existing provider (including Gemini Built-in)
providersRouter.post('/:id/models', requireAuth(), requireAdmin, (req, res) => {
  const existing = getProviderByIdAny(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Provider connection not found.' });
    return;
  }

  const parsed = addModelsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide at least one model ID.' });
    return;
  }

  const merged = parseModelIdsInput([...existing.models, ...parsed.data.models]);
  const updated = updateProviderRecordAny(existing.id, { models: merged });
  res.json({ provider: toPublicProvider(updated!) });
});

providersRouter.post('/:id/test', requireAuth(), requireAdmin, async (req, res) => {
  const provider = getProviderByIdAny(String(req.params.id));
  if (!provider) {
    res.status(404).json({ error: 'Provider connection not found.' });
    return;
  }

  const result = await discoverProviderModels(provider);
  if (result.ok && result.models.length > 0 && provider.type !== 'gemini-builtin') {
    const merged = parseModelIdsInput([...result.models, ...provider.models]);
    updateProviderRecordAny(provider.id, { models: merged });
  }
  res.json(result);
});

providersRouter.delete('/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteProviderRecordAny(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Provider not found or cannot delete built-in Gemini provider.' });
    return;
  }
  res.json({ ok: true });
});
