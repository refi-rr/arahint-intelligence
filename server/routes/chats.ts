import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  appendChatMessage,
  createChatRecord,
  deleteChatRecord,
  getChatById,
  getModelProfileById,
  getProviderByIdAny,
  listActiveChatJobsByUser,
  listAllProviders,
  listAllTools,
  listChatsByUser,
  listMessagesByChat,
  listModelProfiles,
  updateChatRecord,
} from '../db/database.ts';
import {
  collectAttachmentTextForGovernance,
  MAX_CHAT_ATTACHMENT_BYTES,
  MAX_CHAT_ATTACHMENTS,
  MAX_EXTRACTED_TEXT_CHARS,
  parseUploadedChatFile,
} from '../lib/chatAttachments.ts';
import {
  attachChatJobStream,
  getActiveChatJobSnapshot,
  getLatestFailedChatJobSnapshot,
  startBackgroundChatJob,
  stopBackgroundChatJob,
} from '../services/chatJobRunner.ts';
import {
  getFunctionBySlug,
  getKillSwitchConfig,
  getQuotaUsageSnapshot,
  listFunctions,
  listGuardrailRules,
  listPiiRules,
  listSkills,
  listTokenLimits,
  recordUsageLog,
} from '../db/extensionsDb.ts';
import {
  applyPiiMasking,
  checkTokenQuota,
  estimateCostUsd,
  estimateTokenCount,
  evaluateGuardrails,
  evaluateKillSwitch,
} from '../lib/governanceEngine.ts';
import {
  buildAccessibleModelsCatalog,
  canUserAccessModel,
  mergeMappedProfileConfig,
  resolveLockedChatConfig,
} from '../lib/modelAcl.ts';
import { executePythonFunctionIsolated } from '../lib/pythonFunctionEngine.ts';
import {
  buildRagPromptContext,
  shouldSkipRagForTrivialQuery,
} from '../lib/ragEngine.ts';
import { requireAuth, requireMenuAccess } from '../middleware/auth.ts';
import {
  buildChatDataSourcesPromptBlock,
  getNativeDataConnectorTools,
} from '../services/dataIntentRouter.ts';
import { generateGeminiEmbeddings } from '../services/gemini.ts';
import { searchKnowledgeHybrid } from '../services/pgVectorStore.ts';
import { runProviderCompletion } from '../services/providers.ts';
import type {
  ChatAttachment,
  MessageGovernanceMeta,
  ModelParameters,
  PublicUser,
  RagCitation,
  ToolCallTrace,
} from '../types.ts';
import { modelParametersSchema } from './models.ts';

export const chatsRouter = Router();
chatsRouter.use(requireAuth(), requireMenuAccess('chat'));
export const openaiGatewayRouter = Router();

const chatUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CHAT_ATTACHMENT_BYTES,
    files: MAX_CHAT_ATTACHMENTS,
  },
});

const chatAttachmentSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().min(0).max(MAX_CHAT_ATTACHMENT_BYTES),
  kind: z.enum(['image', 'file']),
  dataUrl: z.string().max(9_000_000).optional(),
  extractedText: z.string().max(MAX_EXTRACTED_TEXT_CHARS + 500).optional(),
  truncated: z.boolean().optional(),
});

const createChatSchema = z.object({
  title: z.string().trim().max(120).optional(),
  modelId: z.string().trim().min(1).optional(),
  providerId: z.string().trim().min(1).optional(),
  systemPrompt: z.string().max(4000).optional(),
  collectionIds: z.array(z.string()).optional(),
  toolIds: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).optional(),
  modelParams: modelParametersSchema,
});

const updateChatSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  modelId: z.string().trim().min(1).optional(),
  providerId: z.string().trim().min(1).optional(),
  systemPrompt: z.string().max(4000).optional(),
  collectionIds: z.array(z.string()).optional(),
  toolIds: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).optional(),
  modelParams: modelParametersSchema,
  pinned: z.boolean().optional(),
});

const completionSchema = z.object({
  message: z.string().trim().max(32000).optional().default(''),
  attachments: z.array(chatAttachmentSchema).max(MAX_CHAT_ATTACHMENTS).optional().default([]),
  modelId: z.string().trim().min(1).optional(),
  providerId: z.string().trim().min(1).optional(),
  collectionIds: z.array(z.string()).optional(),
  toolIds: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).optional(),
  modelParams: modelParametersSchema,
  systemPrompt: z.string().max(4000).optional(),
});

function buildSkillsPromptBlock(skillIds: string[]): { prompt: string; appliedNames: string[] } {
  if (skillIds.length === 0) return { prompt: '', appliedNames: [] };
  const allSkills = listSkills().filter((s) => s.enabled);
  const selected = allSkills.filter((s) => skillIds.includes(s.id) || skillIds.includes(s.slug));
  if (selected.length === 0) return { prompt: '', appliedNames: [] };

  const blocks = selected.map(
    (s) => `<skill name="${s.name}" slug="${s.slug}">\n${s.instructions}\n</skill>`
  );
  return {
    prompt: `Active Workspace Skills — follow these instructions carefully:\n\n${blocks.join('\n\n')}`,
    appliedNames: selected.map((s) => s.name),
  };
}

function canUserAccessPipe(user: PublicUser, pipeSlug: string): boolean {
  const fn = getFunctionBySlug(pipeSlug);
  if (!fn || !fn.enabled || fn.type !== 'pipe') return false;
  if (user.role === 'admin') return true;
  if (fn.isGlobal) return true;
  return user.allowedModelIds.includes(`pipe:${fn.slug}`);
}

async function runGlobalFilterStage(params: {
  stage: 'inlet' | 'outlet';
  body: Record<string, unknown>;
  user: PublicUser;
}): Promise<{ body: Record<string, unknown>; appliedFilters: string[] }> {
  const filters = listFunctions().filter(
    (f) => f.enabled && f.type === 'filter' && f.isGlobal
  );
  let current = params.body;
  const appliedFilters: string[] = [];

  for (const fn of filters) {
    const res = await executePythonFunctionIsolated({
      source: fn.pythonCode,
      className: 'Filter',
      methodName: params.stage,
      body: current,
      user: {
        id: params.user.id,
        name: params.user.name,
        email: params.user.email,
        role: params.user.role,
      },
      valves: fn.valves,
    });
    if (res.ok && !res.skipped && res.result && typeof res.result === 'object') {
      current = res.result as Record<string, unknown>;
      appliedFilters.push(`${fn.slug}:${params.stage}`);
    }
  }

  return { body: current, appliedFilters };
}

chatsRouter.post('/attachments/upload', requireAuth('chat:write'), (req, res) => {
  chatUpload.array('files', MAX_CHAT_ATTACHMENTS)(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({
        error:
          uploadErr instanceof Error
            ? uploadErr.message
            : 'Unable to process uploaded attachments.',
      });
      return;
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Please select at least one file or image.' });
      return;
    }

    try {
      const attachments: ChatAttachment[] = [];
      for (const file of files) {
        attachments.push(
          await parseUploadedChatFile({
            originalname: file.originalname,
            mimetype: file.mimetype,
            buffer: file.buffer,
          })
        );
      }
      res.json({ attachments });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse uploaded file.',
      });
    }
  });
});

chatsRouter.get('/', requireAuth(), (req, res) => {
  const chats = listChatsByUser(req.auth!.user.id);
  const activeJobs = listActiveChatJobsByUser(req.auth!.user.id);
  res.json({ chats, activeJobs });
});

chatsRouter.post('/', requireAuth('chat:write'), (req, res) => {
  const parsed = createChatSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat input.' });
    return;
  }

  const pipeFunctions = listFunctions().filter((f) => f.type === 'pipe' && f.enabled);
  const accessible = buildAccessibleModelsCatalog({
    user: req.auth!.user,
    providers: listAllProviders(),
    profiles: listModelProfiles(),
    pipeFunctions,
  });
  const firstAllowed = accessible[0];

  const requestedModelId = parsed.data.modelId || firstAllowed?.id || '';
  if (requestedModelId) {
    if (requestedModelId.startsWith('pipe:')) {
      const slug = requestedModelId.slice('pipe:'.length);
      if (!canUserAccessPipe(req.auth!.user, slug)) {
        res.status(403).json({
          error: `You do not have access to Python Pipe "${requestedModelId}".`,
        });
        return;
      }
    } else {
      const profile = getModelProfileById(requestedModelId);
      if (!canUserAccessModel({ user: req.auth!.user, modelId: requestedModelId, profile })) {
        res.status(403).json({
          error: `You do not have access to model "${requestedModelId}". Contact your administrator.`,
        });
        return;
      }
    }
  }

  const matchedEntry = accessible.find((m) => m.id === requestedModelId) || firstAllowed;
  const providerId = parsed.data.providerId || matchedEntry?.providerId || '';
  const selectedProfile =
    requestedModelId && !requestedModelId.startsWith('pipe:')
      ? getModelProfileById(requestedModelId)
      : null;

  const chat = createChatRecord({
    userId: req.auth!.user.id,
    title: parsed.data.title || 'New Chat',
    providerId,
    modelId: requestedModelId,
    systemPrompt: parsed.data.systemPrompt ?? '',
    collectionIds: selectedProfile ? [...selectedProfile.knowledgeIds] : [],
    toolIds: selectedProfile ? [...selectedProfile.toolIds] : [],
    skillIds: selectedProfile ? [...(selectedProfile.skillIds || [])] : [],
    modelParams: parsed.data.modelParams ?? selectedProfile?.modelParams ?? matchedEntry?.modelParams ?? {},
  });

  res.status(201).json({ chat });
});

chatsRouter.get('/:id', requireAuth(), (req, res) => {
  const chat = getChatById(String(req.params.id), req.auth!.user.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const messages = listMessagesByChat(chat.id, req.auth!.user.id);
  const activeJob = getActiveChatJobSnapshot(chat.id, req.auth!.user.id);
  const lastMsg = messages[messages.length - 1];
  const failedJob =
    !activeJob && lastMsg?.role === 'user'
      ? getLatestFailedChatJobSnapshot(chat.id, req.auth!.user.id)
      : null;
  res.json({ chat, messages, activeJob, failedJob });
});

chatsRouter.get('/:id/jobs/:jobId/stream', requireAuth(), (req, res) => {
  const chat = getChatById(String(req.params.id), req.auth!.user.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const ok = attachChatJobStream({
    jobId: String(req.params.jobId),
    chatId: chat.id,
    userId: req.auth!.user.id,
    res,
    reqOnClose: (cb) => req.on('close', cb),
  });
  if (!ok) {
    res.status(404).json({ error: 'Background job not found.' });
  }
});

chatsRouter.post('/:id/jobs/:jobId/stop', requireAuth('chat:write'), (req, res) => {
  const chat = getChatById(String(req.params.id), req.auth!.user.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const result = stopBackgroundChatJob({
    jobId: String(req.params.jobId),
    chatId: chat.id,
    userId: req.auth!.user.id,
  });
  if (!result.ok) {
    res.status(404).json({ error: 'Background job not found.' });
    return;
  }
  res.json({ ok: true, job: result.job, savedMessage: result.savedMessage });
});

chatsRouter.patch('/:id', requireAuth('chat:write'), (req, res) => {
  const parsed = updateChatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat update.' });
    return;
  }

  const existing = getChatById(String(req.params.id), req.auth!.user.id);
  if (!existing) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }

  const targetModelId = parsed.data.modelId || existing.modelId;
  let targetProfile = null;
  if (targetModelId) {
    if (targetModelId.startsWith('pipe:')) {
      if (!canUserAccessPipe(req.auth!.user, targetModelId.slice('pipe:'.length))) {
        res.status(403).json({ error: `You do not have access to "${targetModelId}".` });
        return;
      }
    } else {
      targetProfile = getModelProfileById(targetModelId);
      if (
        parsed.data.modelId &&
        !canUserAccessModel({ user: req.auth!.user, modelId: targetModelId, profile: targetProfile })
      ) {
        res.status(403).json({
          error: `You do not have access to model "${targetModelId}".`,
        });
        return;
      }
    }
  }

  const chat = updateChatRecord(existing.id, req.auth!.user.id, {
    title: parsed.data.title,
    modelId: parsed.data.modelId,
    providerId: parsed.data.providerId,
    systemPrompt: parsed.data.systemPrompt,
    modelParams: parsed.data.modelParams,
    pinned: parsed.data.pinned,
    collectionIds: targetProfile ? [...targetProfile.knowledgeIds] : [],
    toolIds: targetProfile ? [...targetProfile.toolIds] : [],
    skillIds: targetProfile ? [...(targetProfile.skillIds || [])] : [],
  });
  res.json({ chat });
});

chatsRouter.delete('/:id', requireAuth('chat:write'), (req, res) => {
  const ok = deleteChatRecord(String(req.params.id), req.auth!.user.id);
  if (!ok) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  res.json({ ok: true });
});

// Background-capable Streaming SSE Chat Completion with Attachments, Kill Switch, Token Limits, PII Masking, Guardrails, Skills, Custom Params, Python Filter/Pipe, RAG & Tools
chatsRouter.post('/:id/completions', requireAuth('chat:write'), async (req, res) => {
  const startedAt = Date.now();
  const user = req.auth!.user;
  const chat = getChatById(String(req.params.id), user.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }

  const existingActiveJob = getActiveChatJobSnapshot(chat.id, user.id);
  if (existingActiveJob && existingActiveJob.status === 'running') {
    res.status(409).json({
      error: 'An AI response is already running in the background for this chat.',
      activeJobId: existingActiveJob.id,
    });
    return;
  }

  const parsed = completionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid prompt.' });
    return;
  }

  const rawAttachments = parsed.data.attachments as ChatAttachment[];
  const rawMessage = parsed.data.message.trim();
  if (!rawMessage && rawAttachments.length === 0) {
    res.status(400).json({ error: 'Please enter a message or attach a file/image.' });
    return;
  }
  const effectiveRawMessage =
    rawMessage || `Please analyze the attached file(s) or image(s): ${rawAttachments.map((a) => a.name).join(', ')}`;

  const requestedModelId = parsed.data.modelId || chat.modelId;
  if (!requestedModelId) {
    res.status(403).json({ error: 'No authorized model is assigned to your account yet.' });
    return;
  }

  const isPipe = requestedModelId.startsWith('pipe:');
  const pipeFn = isPipe ? getFunctionBySlug(requestedModelId.slice('pipe:'.length)) : null;
  const profile = isPipe ? null : getModelProfileById(requestedModelId);

  if (isPipe) {
    if (!pipeFn || !canUserAccessPipe(user, pipeFn.slug)) {
      res.status(403).json({
        error: `Access denied: Python Pipe "${requestedModelId}" is disabled or not permitted.`,
      });
      return;
    }
  } else {
    if (!canUserAccessModel({ user, modelId: requestedModelId, profile })) {
      res.status(403).json({
        error: `Access denied: model "${requestedModelId}" is not permitted for your account.`,
      });
      return;
    }
  }

  const allProviders = listAllProviders().filter((p) => p.enabled);
  const provider = isPipe
    ? null
    : profile
      ? getProviderByIdAny(profile.providerId)
      : (parsed.data.providerId ? getProviderByIdAny(parsed.data.providerId) : null) ||
        allProviders.find((p) => p.models.includes(requestedModelId)) ||
        getProviderByIdAny(chat.providerId);

  if (!isPipe && (!provider || !provider.enabled)) {
    res.status(400).json({ error: 'Selected AI provider is disabled or unavailable.' });
    return;
  }

  const effectiveProviderId = isPipe ? 'pipe-function' : provider!.id;
  const effectiveBaseModelId = isPipe
    ? requestedModelId
    : profile
      ? profile.baseModelId
      : requestedModelId;

  // --- Governance Step 1: Kill Switch ---
  const killCheck = evaluateKillSwitch({
    config: getKillSwitchConfig(),
    providerId: effectiveProviderId,
    modelId: requestedModelId,
    userRole: user.role,
  });
  if (killCheck.blocked) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: requestedModelId,
      providerId: effectiveProviderId,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'blocked_killswitch',
      guardrailAction: 'kill_switch',
    });
    res.status(503).json({ error: killCheck.reason });
    return;
  }

  // --- Governance Step 2: Token Usage Quota ---
  const attachmentTextForQuota = collectAttachmentTextForGovernance(rawAttachments);
  const estimatedPromptTokens = estimateTokenCount(
    attachmentTextForQuota ? `${effectiveRawMessage}\n${attachmentTextForQuota}` : effectiveRawMessage
  );
  const quotaCheck = checkTokenQuota({
    limits: listTokenLimits(),
    usage: getQuotaUsageSnapshot(user.id, user.tenantId),
    userId: user.id,
    tenantId: user.tenantId,
    estimatedRequestTokens: estimatedPromptTokens,
  });
  if (!quotaCheck.allowed) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: requestedModelId,
      providerId: effectiveProviderId,
      promptTokens: estimatedPromptTokens,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'blocked_limit',
      guardrailAction: 'token_limit',
    });
    res.status(429).json({ error: quotaCheck.reason });
    return;
  }

  // --- Governance Step 3 & 4: Input PII Masking & Input Guardrails (Prompt + Attached File Text) ---
  const piiRules = listPiiRules();
  const guardrailRules = listGuardrailRules();
  const inputPii = applyPiiMasking(effectiveRawMessage, piiRules, 'input');
  let totalInputPiiRedactions = inputPii.redactionCount;

  const inputGuard = evaluateGuardrails(inputPii.maskedText, guardrailRules, 'input');
  if (!inputGuard.allowed) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: requestedModelId,
      providerId: effectiveProviderId,
      promptTokens: estimatedPromptTokens,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'blocked_guardrail',
      guardrailAction: `block:${inputGuard.hits.map((h) => h.ruleName).join(',')}`,
      piiMaskedCount: totalInputPiiRedactions,
    });
    res.status(400).json({ error: inputGuard.blockMessage || 'Blocked by guardrail policy.' });
    return;
  }

  const allInputGuardHits = [...inputGuard.hits];
  const sanitizedAttachments: ChatAttachment[] = [];
  for (const att of rawAttachments) {
    if (att.kind === 'file' && att.extractedText) {
      const attPii = applyPiiMasking(att.extractedText, piiRules, 'input');
      totalInputPiiRedactions += attPii.redactionCount;
      const attGuard = evaluateGuardrails(attPii.maskedText, guardrailRules, 'input');
      if (!attGuard.allowed) {
        recordUsageLog({
          userId: user.id,
          tenantId: user.tenantId,
          modelId: requestedModelId,
          providerId: effectiveProviderId,
          promptTokens: estimatedPromptTokens,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - startedAt,
          status: 'blocked_guardrail',
          guardrailAction: `block:${attGuard.hits.map((h) => h.ruleName).join(',')}`,
          piiMaskedCount: totalInputPiiRedactions,
        });
        res.status(400).json({
          error: attGuard.blockMessage || `Attachment "${att.name}" blocked by guardrail policy.`,
        });
        return;
      }
      allInputGuardHits.push(...attGuard.hits);
      sanitizedAttachments.push({ ...att, extractedText: attGuard.sanitizedText });
    } else {
      sanitizedAttachments.push(att);
    }
  }

  const sanitizedUserPrompt = inputGuard.sanitizedText;
  const chatModelParams = parsed.data.modelParams ?? chat.modelParams ?? {};
  const chatSystemPrompt = parsed.data.systemPrompt ?? chat.systemPrompt;

  const merged = resolveLockedChatConfig({
    profile,
    chatSystemPrompt,
    chatModelParams,
  });

  // Persist user message (with masked text/attachments) & update chat title/settings
  const existingMessages = listMessagesByChat(chat.id, user.id);
  const titleCandidate =
    rawMessage || rawAttachments.map((a) => a.name).join(', ') || 'New Chat';
  const autoTitle =
    existingMessages.length === 0 &&
    (chat.title === 'New Chat' ||
      chat.title === 'Welcome to OpenDeck' ||
      chat.title === 'Welcome to Arahint Intelligence (AI)')
      ? titleCandidate.slice(0, 56).replace(/\s+/g, ' ').trim()
      : chat.title;

  updateChatRecord(chat.id, user.id, {
    title: autoTitle,
    modelId: requestedModelId,
    providerId: effectiveProviderId,
    collectionIds: merged.collectionIds,
    toolIds: merged.toolIds,
    skillIds: merged.skillIds,
    modelParams: chatModelParams,
    systemPrompt: chatSystemPrompt,
  });

  const userMsg = appendChatMessage({
    chatId: chat.id,
    role: 'user',
    content: sanitizedUserPrompt,
    attachments: sanitizedAttachments.length > 0 ? sanitizedAttachments : undefined,
  });

  const historyMessages = [...existingMessages, userMsg].map((m) => ({
    role: m.role,
    content: m.content,
    attachments: m.attachments,
  }));

  startBackgroundChatJob({
    chatId: chat.id,
    user,
    requestedModelId,
    effectiveProviderId,
    effectiveBaseModelId,
    isPipe,
    pipeFn: pipeFn ? { pythonCode: pipeFn.pythonCode, valves: pipeFn.valves } : null,
    provider,
    sanitizedUserPrompt,
    historyMessages,
    mergedConfig: merged,
    inputPiiRedactionCount: totalInputPiiRedactions,
    inputGuardHits: allInputGuardHits.map((h) => ({ ruleName: h.ruleName, action: h.action })),
    estimatedPromptTokens,
    startedAt,
    res,
    userMsg,
    autoTitle,
    reqOnClose: (cb) => req.on('close', cb),
  });
});

// --- OpenWebUI & OpenAI-Compatible API Gateway (/api/v1/* and /api/chat/completions) ---
openaiGatewayRouter.get('/models', requireAuth('models:read'), (req, res) => {
  const pipeFunctions = listFunctions().filter((f) => f.type === 'pipe' && f.enabled);
  const accessible = buildAccessibleModelsCatalog({
    user: req.auth!.user,
    providers: listAllProviders(),
    profiles: listModelProfiles(),
    pipeFunctions,
  });

  const data = accessible.map((m) => ({
    id: m.id,
    name: m.name,
    object: 'model',
    owned_by: m.isPipeFunction
      ? 'opendeck-pipe'
      : m.isProfile
        ? 'opendeck-profile'
        : m.providerName,
    provider_id: m.providerId,
    provider_type: m.providerType,
    info: {
      base_model_id: m.baseModelId,
      is_profile: m.isProfile,
      is_pipe_function: Boolean(m.isPipeFunction),
      access_control: m.accessControl || 'acl',
      meta: {
        description: m.description,
        knowledge_ids: m.knowledgeIds,
        tool_ids: m.toolIds,
        skill_ids: m.skillIds || [],
        params: m.modelParams || {},
      },
    },
  }));

  res.json({ object: 'list', data });
});

export async function handleOpenWebUICompletion(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  const user = req.auth!.user;

  const schema = z.object({
    model: z.string().trim().min(1),
    messages: z
      .array(
        z.object({
          role: z.enum(['system', 'user', 'assistant']),
          content: z.string(),
        })
      )
      .min(1),
    collection_ids: z.array(z.string()).optional(),
    tool_ids: z.array(z.string()).optional(),
    skill_ids: z.array(z.string()).optional(),
    enable_tools: z.boolean().optional().default(false),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    top_k: z.number().int().min(1).max(500).optional(),
    max_tokens: z.number().int().min(16).max(128000).optional(),
    reasoning_effort: z.enum(['off', 'low', 'medium', 'high']).optional(),
    thinking_budget: z.number().int().min(0).max(65536).optional(),
    presence_penalty: z.number().min(-2).max(2).optional(),
    frequency_penalty: z.number().min(-2).max(2).optional(),
    seed: z.number().int().optional(),
    stop: z.array(z.string().max(64)).max(8).optional(),
    custom_params: z.record(z.string(), z.unknown()).optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid OpenWebUI chat completion payload.' });
    return;
  }

  const isPipe = parsed.data.model.startsWith('pipe:');
  const pipeFn = isPipe ? getFunctionBySlug(parsed.data.model.slice('pipe:'.length)) : null;
  const profile = isPipe ? null : getModelProfileById(parsed.data.model);

  if (isPipe) {
    if (!pipeFn || !canUserAccessPipe(user, pipeFn.slug)) {
      res.status(403).json({
        error: `Access denied: Python Pipe "${parsed.data.model}" is disabled or not permitted.`,
      });
      return;
    }
  } else if (!canUserAccessModel({ user, modelId: parsed.data.model, profile })) {
    res.status(403).json({
      error: `Access denied: model "${parsed.data.model}" is not permitted for your account.`,
    });
    return;
  }

  const providers = listAllProviders().filter((p) => p.enabled);
  const matchedProvider = isPipe
    ? null
    : profile
      ? providers.find((p) => p.id === profile.providerId)
      : providers.find((p) => p.models.includes(parsed.data.model));

  if (!isPipe && !matchedProvider) {
    res.status(400).json({ error: `No enabled AI provider serves model "${parsed.data.model}".` });
    return;
  }

  const effectiveProviderId = isPipe ? 'pipe-function' : matchedProvider!.id;
  const effectiveBaseModelId = isPipe
    ? parsed.data.model
    : profile
      ? profile.baseModelId
      : parsed.data.model;

  // 1. Kill Switch check
  const killCheck = evaluateKillSwitch({
    config: getKillSwitchConfig(),
    providerId: effectiveProviderId,
    modelId: parsed.data.model,
    userRole: user.role,
  });
  if (killCheck.blocked) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: parsed.data.model,
      providerId: effectiveProviderId,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'blocked_killswitch',
      guardrailAction: 'kill_switch',
    });
    res.status(503).json({ error: killCheck.reason });
    return;
  }

  const systemParts = parsed.data.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content);
  const nonSystemRaw = parsed.data.messages.filter((m) => m.role !== 'system');
  const lastUserRaw = [...nonSystemRaw].reverse().find((m) => m.role === 'user')?.content || '';

  // 2. Token Quota check
  const estimatedPrompt = estimateTokenCount(parsed.data.messages.map((m) => m.content).join('\n'));
  const quotaCheck = checkTokenQuota({
    limits: listTokenLimits(),
    usage: getQuotaUsageSnapshot(user.id, user.tenantId),
    userId: user.id,
    tenantId: user.tenantId,
    estimatedRequestTokens: estimatedPrompt,
  });
  if (!quotaCheck.allowed) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: parsed.data.model,
      providerId: effectiveProviderId,
      promptTokens: estimatedPrompt,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'blocked_limit',
      guardrailAction: 'token_limit',
    });
    res.status(429).json({ error: quotaCheck.reason });
    return;
  }

  // 3. Input PII Masking & Input Guardrails on user messages
  const piiRules = listPiiRules();
  const guardrailRules = listGuardrailRules();
  let totalPii = 0;
  const guardrailWarnings: string[] = [];
  const sanitizedHistory: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [];

  for (const m of nonSystemRaw) {
    if (m.role === 'user') {
      const piiRes = applyPiiMasking(m.content, piiRules, 'input');
      totalPii += piiRes.redactionCount;
      const gRes = evaluateGuardrails(piiRes.maskedText, guardrailRules, 'input');
      if (!gRes.allowed) {
        recordUsageLog({
          userId: user.id,
          tenantId: user.tenantId,
          modelId: parsed.data.model,
          providerId: effectiveProviderId,
          promptTokens: estimatedPrompt,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - startedAt,
          status: 'blocked_guardrail',
          guardrailAction: `block:${gRes.hits.map((h) => h.ruleName).join(',')}`,
          piiMaskedCount: totalPii,
        });
        res.status(400).json({ error: gRes.blockMessage || 'Blocked by guardrail policy.' });
        return;
      }
      for (const h of gRes.hits) guardrailWarnings.push(`${h.ruleName} (${h.action})`);
      sanitizedHistory.push({ role: 'user', content: gRes.sanitizedText });
    } else {
      sanitizedHistory.push(m);
    }
  }

  const reqModelParams: ModelParameters = {
    temperature: parsed.data.temperature,
    topP: parsed.data.top_p,
    topK: parsed.data.top_k,
    maxTokens: parsed.data.max_tokens,
    reasoningEffort: parsed.data.reasoning_effort,
    thinkingBudget: parsed.data.thinking_budget,
    presencePenalty: parsed.data.presence_penalty,
    frequencyPenalty: parsed.data.frequency_penalty,
    seed: parsed.data.seed,
    stopSequences: parsed.data.stop,
    customParams: parsed.data.custom_params,
  };

  const merged =
    user.role === 'admin'
      ? mergeMappedProfileConfig({
          profile,
          chatCollectionIds: parsed.data.collection_ids || [],
          chatToolIds: parsed.data.tool_ids || [],
          chatSystemPrompt: systemParts.join('\n\n'),
          chatSkillIds: parsed.data.skill_ids || [],
          chatModelParams: reqModelParams,
        })
      : resolveLockedChatConfig({
          profile,
          chatSystemPrompt: systemParts.join('\n\n'),
          chatModelParams: reqModelParams,
        });

  const lastUserSanitized =
    [...sanitizedHistory].reverse().find((m) => m.role === 'user')?.content || lastUserRaw;

  let citations: RagCitation[] = [];
  let ragPrompt = '';
  if (
    merged.collectionIds.length > 0 &&
    lastUserSanitized &&
    !shouldSkipRagForTrivialQuery(lastUserSanitized)
  ) {
    const [queryEmb] = await generateGeminiEmbeddings([lastUserSanitized]);
    const hybrid = await searchKnowledgeHybrid({
      query: lastUserSanitized,
      queryEmbedding: queryEmb,
      collectionIds: merged.collectionIds,
      topK: 4,
      maxContextTokens: 1600,
    });
    if (hybrid.matches.length > 0) {
      ragPrompt = buildRagPromptContext(hybrid.matches);
      citations = hybrid.matches.map((h) => ({
        chunkId: h.id,
        documentId: h.documentId,
        documentName: h.documentName,
        collectionId: h.collectionId,
        collectionName: h.collectionName,
        chunkIndex: h.chunkIndex,
        score: h.score,
        excerpt: h.content.slice(0, 320),
      }));
    }
  }

  const skillsBlock = buildSkillsPromptBlock(merged.skillIds);
  let effectiveSystemPrompt = [merged.systemPrompt, skillsBlock.prompt, ragPrompt]
    .filter(Boolean)
    .join('\n\n');

  const allTools = listAllTools().filter((t) => t.enabled);
  const tools =
    merged.toolIds.length > 0
      ? allTools.filter((t) => merged.toolIds.includes(t.id))
      : user.role === 'admin' && parsed.data.enable_tools
        ? allTools
        : [];

  try {
    const inletRes = await runGlobalFilterStage({
      stage: 'inlet',
      body: {
        model: parsed.data.model,
        systemPrompt: effectiveSystemPrompt,
        messages: sanitizedHistory,
        params: merged.modelParams,
      },
      user,
    });
    const finalHistory = Array.isArray(inletRes.body.messages)
      ? (inletRes.body.messages as Array<{ role: 'user' | 'assistant' | 'system'; content: string }>)
      : sanitizedHistory;
    if (typeof inletRes.body.systemPrompt === 'string') {
      effectiveSystemPrompt = inletRes.body.systemPrompt;
    }

    let rawContent = '';
    let reasoning: string | undefined;
    let toolCalls: ToolCallTrace[] = [];
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;

    if (isPipe && pipeFn) {
      const pipeRes = await executePythonFunctionIsolated({
        source: pipeFn.pythonCode,
        className: 'Pipe',
        methodName: 'pipe',
        body: {
          model: parsed.data.model,
          systemPrompt: effectiveSystemPrompt,
          messages: finalHistory,
          params: merged.modelParams,
        },
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
        valves: pipeFn.valves,
      });
      if (!pipeRes.ok) throw new Error(pipeRes.error || 'Python Pipe failed.');
      rawContent =
        typeof pipeRes.result === 'string'
          ? pipeRes.result
          : JSON.stringify(pipeRes.result, null, 2);
    } else {
      const result = await runProviderCompletion({
        provider: matchedProvider!,
        modelId: effectiveBaseModelId,
        systemPrompt: effectiveSystemPrompt,
        history: finalHistory,
        tools,
        userId: user.id,
        collectionIds: merged.collectionIds,
        modelParams: merged.modelParams,
        callbacks: {
          onDelta: () => {},
          onToolCall: () => {},
        },
      });
      rawContent = result.content;
      reasoning = result.reasoning;
      toolCalls = result.toolCalls;
      usage = result.usage;
    }

    const outGuard = evaluateGuardrails(rawContent, guardrailRules, 'output');
    let finalContent = !outGuard.allowed
      ? outGuard.blockMessage || 'Response blocked by output guardrail policy.'
      : outGuard.sanitizedText;
    for (const h of outGuard.hits) guardrailWarnings.push(`${h.ruleName} (${h.action})`);

    const outPii = applyPiiMasking(finalContent, piiRules, 'output');
    totalPii += outPii.redactionCount;
    finalContent = outPii.maskedText;

    const outletRes = await runGlobalFilterStage({
      stage: 'outlet',
      body: {
        model: parsed.data.model,
        content: finalContent,
      },
      user,
    });
    if (typeof outletRes.body.content === 'string') {
      finalContent = outletRes.body.content;
    }

    const promptTokens = usage?.promptTokens || estimatedPrompt;
    const completionTokens = usage?.completionTokens || estimateTokenCount(finalContent);
    const totalTokens = usage?.totalTokens || promptTokens + completionTokens;
    const estimatedCostUsd = estimateCostUsd(promptTokens, completionTokens);

    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: parsed.data.model,
      providerId: effectiveProviderId,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd,
      latencyMs: Date.now() - startedAt,
      status: !outGuard.allowed ? 'blocked_guardrail' : 'ok',
      guardrailAction: guardrailWarnings.length > 0 ? guardrailWarnings.join('; ') : null,
      piiMaskedCount: totalPii,
    });

    res.json({
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: parsed.data.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: finalContent,
            reasoning_content: reasoning,
          },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
      },
      opendeck_citations: citations,
      opendeck_tool_calls: toolCalls,
      opendeck_governance: {
        pii_masked_count: totalPii,
        guardrail_warnings: guardrailWarnings,
        applied_skills: skillsBlock.appliedNames,
        estimated_cost_usd: estimatedCostUsd,
      },
    });
  } catch (err) {
    recordUsageLog({
      userId: user.id,
      tenantId: user.tenantId,
      modelId: parsed.data.model,
      providerId: effectiveProviderId,
      promptTokens: estimatedPrompt,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
    });
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Upstream model error.',
    });
  }
}

openaiGatewayRouter.post('/chat/completions', requireAuth('chat:write'), handleOpenWebUICompletion);
