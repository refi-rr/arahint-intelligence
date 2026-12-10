import { Router } from 'express';
import { z } from 'zod';
import {
  createModelProfile,
  deleteModelProfile,
  getModelProfileById,
  getProviderByIdAny,
  listAllProviders,
  listModelProfiles,
  updateModelProfile,
  updateProviderRecordAny,
} from '../db/database.ts';
import { listFunctions } from '../db/extensionsDb.ts';
import { buildAccessibleModelsCatalog, canUserAccessModel } from '../lib/modelAcl.ts';
import { parseModelIdsInput } from '../lib/providerUtils.ts';
import { requireAdmin, requireAuth } from '../middleware/auth.ts';

export const modelsRouter = Router();
export const modelProfilesRouter = Router();

export const modelParametersSchema = z
  .object({
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    topK: z.number().int().min(1).max(500).optional(),
    maxTokens: z.number().int().min(16).max(128000).optional(),
    reasoningEffort: z.enum(['off', 'low', 'medium', 'high']).optional(),
    thinkingBudget: z.number().int().min(0).max(65536).optional(),
    presencePenalty: z.number().min(-2).max(2).optional(),
    frequencyPenalty: z.number().min(-2).max(2).optional(),
    seed: z.number().int().optional(),
    stopSequences: z.array(z.string().max(64)).max(8).optional(),
    customParams: z.record(z.string(), z.unknown()).optional(),
  })
  .optional();

const createProfileSchema = z.object({
  id: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{1,62}$/, 'Model ID must be lowercase alphanumeric with . _ or -'),
  name: z.string().trim().min(2, 'Display name is required').max(80),
  description: z.string().trim().max(300).optional().default(''),
  providerId: z.string().trim().min(1, 'Provider is required'),
  baseModelId: z.string().trim().min(1, 'Base model ID is required').max(160),
  systemPrompt: z.string().max(4000).optional().default(''),
  knowledgeIds: z.array(z.string()).optional().default([]),
  toolIds: z.array(z.string()).optional().default([]),
  skillIds: z.array(z.string()).optional().default([]),
  modelParams: modelParametersSchema.default({}),
  accessControl: z.enum(['public', 'restricted']).optional().default('restricted'),
  allowedUserIds: z.array(z.string()).optional().default([]),
  enabled: z.boolean().optional().default(true),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  providerId: z.string().trim().min(1).optional(),
  baseModelId: z.string().trim().min(1).max(160).optional(),
  systemPrompt: z.string().max(4000).optional(),
  knowledgeIds: z.array(z.string()).optional(),
  toolIds: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).optional(),
  modelParams: modelParametersSchema,
  accessControl: z.enum(['public', 'restricted']).optional(),
  allowedUserIds: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

// Returns the ACL-filtered catalog of models, mapped profiles, and Python Pipe functions accessible to the current user
modelsRouter.get('/', requireAuth('models:read'), (req, res) => {
  const providers = listAllProviders();
  const profiles = listModelProfiles();
  const pipeFunctions = listFunctions().filter((f) => f.type === 'pipe' && f.enabled);
  const models = buildAccessibleModelsCatalog({
    user: req.auth!.user,
    providers,
    profiles,
    pipeFunctions,
  });
  res.json({ models });
});

// Returns mapped Model Profiles (admin sees all; non-admin sees only profiles they are permitted to use)
modelProfilesRouter.get('/', requireAuth('models:read'), (req, res) => {
  const all = listModelProfiles();
  if (req.auth!.user.role === 'admin') {
    res.json({ profiles: all });
    return;
  }
  const permitted = all.filter((profile) =>
    canUserAccessModel({
      user: req.auth!.user,
      modelId: profile.id,
      profile,
    })
  );
  res.json({ profiles: permitted });
});

// Admin-only: Create a mapped Model Profile binding Base Model + Knowledge + Tools + User ACL
modelProfilesRouter.post('/', requireAuth(), requireAdmin, (req, res) => {
  const parsed = createProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid model profile.' });
    return;
  }

  if (getModelProfileById(parsed.data.id)) {
    res.status(409).json({ error: `Model profile ID "${parsed.data.id}" already exists.` });
    return;
  }

  const provider = getProviderByIdAny(parsed.data.providerId);
  if (!provider) {
    res.status(404).json({ error: 'Selected AI provider does not exist.' });
    return;
  }

  // Ensure the chosen baseModelId is also registered on the provider (and enable provider if needed)
  if (!provider.models.includes(parsed.data.baseModelId)) {
    updateProviderRecordAny(provider.id, {
      models: parseModelIdsInput([...provider.models, parsed.data.baseModelId]),
    });
  }

  const profile = createModelProfile({
    ...parsed.data,
    createdBy: req.auth!.user.id,
  });

  res.status(201).json({ profile });
});

// Admin-only: Update a mapped Model Profile
modelProfilesRouter.patch('/:id', requireAuth(), requireAdmin, (req, res) => {
  const existing = getModelProfileById(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Model profile not found.' });
    return;
  }

  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid model profile update.' });
    return;
  }

  const targetProviderId = parsed.data.providerId || existing.providerId;
  const targetProvider = getProviderByIdAny(targetProviderId);
  if (!targetProvider) {
    res.status(404).json({ error: 'Selected AI provider does not exist.' });
    return;
  }

  if (parsed.data.baseModelId && !targetProvider.models.includes(parsed.data.baseModelId)) {
    updateProviderRecordAny(targetProvider.id, {
      models: parseModelIdsInput([...targetProvider.models, parsed.data.baseModelId]),
    });
  }

  const profile = updateModelProfile(existing.id, parsed.data);
  res.json({ profile });
});

// Admin-only: Delete a mapped Model Profile
modelProfilesRouter.delete('/:id', requireAuth(), requireAdmin, (req, res) => {
  const ok = deleteModelProfile(String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Model profile not found.' });
    return;
  }
  res.json({ ok: true });
});

modelsRouter.use('/profiles', modelProfilesRouter);
