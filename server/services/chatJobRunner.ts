import crypto from 'node:crypto';
import type { Response } from 'express';
import {
  appendChatMessage,
  createChatJobRecord,
  finishChatJobRecord,
  getActiveChatJobForChat,
  getChatJobById,
  getChatMessageById,
  getLatestChatJobForChat,
  listAllTools,
  updateChatJobProgressRecord,
} from '../db/database.ts';
import {
  getKillSwitchConfig,
  listFunctions,
  listGuardrailRules,
  listPiiRules,
  listSkills,
  recordUsageLog,
} from '../db/extensionsDb.ts';
import { chatJobManager, type SseSubscriber } from '../lib/chatJobManager.ts';
import {
  applyPiiMasking,
  estimateCostUsd,
  estimateTokenCount,
  evaluateGuardrails,
} from '../lib/governanceEngine.ts';
import { executePythonFunctionIsolated } from '../lib/pythonFunctionEngine.ts';
import { buildRagPromptContext, shouldSkipRagForTrivialQuery } from '../lib/ragEngine.ts';
import {
  buildChatDataSourcesPromptBlock,
  getNativeDataConnectorTools,
} from './dataIntentRouter.ts';
import { generateGeminiEmbeddings } from './gemini.ts';
import { searchKnowledgeHybrid } from './pgVectorStore.ts';
import { runProviderCompletion } from './providers.ts';
import type {
  ChatAttachment,
  ChatJobSnapshot,
  ChatMessage,
  MessageGovernanceMeta,
  ModelParameters,
  ProviderRecord,
  PublicUser,
  RagCitation,
  ToolCallTrace,
} from '../types.ts';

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

export function createExpressSseSubscriber(res: Response): SseSubscriber {
  return {
    write: (chunk: string) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(chunk);
      }
    },
    end: () => {
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    },
    isClosed: () => res.writableEnded || res.destroyed,
  };
}

export function initSseHeaders(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

export function getActiveChatJobSnapshot(chatId: string, userId: string): ChatJobSnapshot | null {
  const live = chatJobManager.getActiveJobForChat(chatId, userId);
  if (live) {
    return chatJobManager.toSnapshot(live);
  }
  return getActiveChatJobForChat(chatId, userId);
}

export function getLatestFailedChatJobSnapshot(
  chatId: string,
  userId: string
): ChatJobSnapshot | null {
  const latest = getLatestChatJobForChat(chatId, userId);
  if (latest && latest.status === 'failed') {
    return latest;
  }
  return null;
}

function formatReadableJobError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Model completion failed.';
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: number; message?: string; status?: string };
        message?: string;
      };
      const nestedMsg = parsed.error?.message || parsed.message;
      if (nestedMsg) {
        const prefix = parsed.error?.code ? `Upstream model error (${parsed.error.code}): ` : '';
        return `${prefix}${nestedMsg}`;
      }
    } catch {
      // keep raw message
    }
  }
  return raw;
}

export function getLatestFailedChatJobSnapshot(
  chatId: string,
  userId: string
): ChatJobSnapshot | null {
  const latest = getLatestChatJobForChat(chatId, userId);
  if (latest && latest.status === 'failed') {
    return latest;
  }
  return null;
}

function formatReadableJobError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Model completion failed.';
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: number; message?: string; status?: string };
        message?: string;
      };
      const nestedMsg = parsed.error?.message || parsed.message;
      if (nestedMsg) {
        const prefix = parsed.error?.code ? `Upstream model error (${parsed.error.code}): ` : '';
        return `${prefix}${nestedMsg}`;
      }
    } catch {
      // keep raw message
    }
  }
  return raw;
}

export function attachChatJobStream(params: {
  jobId: string;
  chatId: string;
  userId: string;
  res: Response;
  reqOnClose: (cb: () => void) => void;
}): boolean {
  const dbJob = getChatJobById(params.jobId, params.userId);
  if (!dbJob || dbJob.chatId !== params.chatId) {
    return false;
  }

  initSseHeaders(params.res);
  const subscriber = createExpressSseSubscriber(params.res);

  // If job is actively running in memory, replay live snapshot + attach subscriber
  if (chatJobManager.attachSubscriber(params.jobId, subscriber, true)) {
    params.reqOnClose(() => {
      // Closing browser/tab or navigating away ONLY detaches SSE — job keeps running
      chatJobManager.detachSubscriber(params.jobId, subscriber);
    });
    return true;
  }

  // Otherwise job already finished in SQLite — replay terminal event immediately
  if (dbJob.status === 'completed' && dbJob.assistantMessageId) {
    const msg = getChatMessageById(dbJob.assistantMessageId);
    if (msg) {
      subscriber.write(`event: done\ndata: ${JSON.stringify({ message: msg })}\n\n`);
      subscriber.end();
      return true;
    }
  }

  if (dbJob.status === 'stopped') {
    const msg = dbJob.assistantMessageId ? getChatMessageById(dbJob.assistantMessageId) : null;
    subscriber.write(
      `event: stopped\ndata: ${JSON.stringify({ jobId: dbJob.id, message: msg })}\n\n`
    );
    subscriber.end();
    return true;
  }

  subscriber.write(
    `event: error\ndata: ${JSON.stringify({ error: dbJob.errorMessage || 'Model completion failed.' })}\n\n`
  );
  subscriber.end();
  return true;
}

export function stopBackgroundChatJob(params: {
  jobId: string;
  chatId: string;
  userId: string;
}): { ok: boolean; job: ChatJobSnapshot | null; savedMessage: ChatMessage | null } {
  const dbJob = getChatJobById(params.jobId, params.userId);
  if (!dbJob || dbJob.chatId !== params.chatId) {
    return { ok: false, job: null, savedMessage: null };
  }

  const runtime = chatJobManager.getJob(params.jobId);
  if (!runtime || runtime.status !== 'running') {
    return {
      ok: true,
      job: dbJob,
      savedMessage: dbJob.assistantMessageId ? getChatMessageById(dbJob.assistantMessageId) : null,
    };
  }

  let savedMessage: ChatMessage | null = null;
  if (runtime.partialContent.trim() || runtime.toolCalls.length > 0) {
    const contentToSave = runtime.partialContent.trim()
      ? `${runtime.partialContent}\n\n_[Generation stopped by user]_`
      : '_[Generation stopped by user before text output]_';
    savedMessage = appendChatMessage({
      chatId: runtime.chatId,
      role: 'assistant',
      content: contentToSave,
      modelId: runtime.modelId,
      reasoning: runtime.reasoning || undefined,
      citations: runtime.citations.length > 0 ? runtime.citations : undefined,
      toolCalls: runtime.toolCalls.length > 0 ? runtime.toolCalls : undefined,
    });
  }

  chatJobManager.stopJob(params.jobId, savedMessage || undefined);
  const updated = finishChatJobRecord(params.jobId, {
    status: 'stopped',
    partialContent: runtime.partialContent,
    reasoning: runtime.reasoning,
    citations: runtime.citations,
    toolCalls: runtime.toolCalls,
    assistantMessageId: savedMessage?.id,
  });

  return { ok: true, job: updated, savedMessage };
}

export interface StartBackgroundJobParams {
  chatId: string;
  user: PublicUser;
  requestedModelId: string;
  effectiveProviderId: string;
  effectiveBaseModelId: string;
  isPipe: boolean;
  pipeFn: { pythonCode: string; valves: Record<string, unknown> } | null;
  provider: ProviderRecord | null;
  sanitizedUserPrompt: string;
  historyMessages: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
    attachments?: ChatAttachment[];
  }>;
  mergedConfig: {
    systemPrompt: string;
    collectionIds: string[];
    toolIds: string[];
    skillIds: string[];
    modelParams: ModelParameters;
  };
  inputPiiRedactionCount: number;
  inputGuardHits: Array<{ ruleName: string; action: string }>;
  estimatedPromptTokens: number;
  startedAt: number;
  res?: Response;
  userMsg: ChatMessage;
  autoTitle: string;
  reqOnClose?: (cb: () => void) => void;
}

export function startBackgroundChatJob(params: StartBackgroundJobParams): string {
  const jobId = crypto.randomUUID();
  const dbJob = createChatJobRecord({
    id: jobId,
    chatId: params.chatId,
    userId: params.user.id,
    modelId: params.requestedModelId,
  });
  const runtime = chatJobManager.createJob({
    id: jobId,
    chatId: params.chatId,
    userId: params.user.id,
    modelId: params.requestedModelId,
    startedAt: dbJob.startedAt,
  });

  if (params.res) {
    initSseHeaders(params.res);
    const subscriber = createExpressSseSubscriber(params.res);
    subscriber.write(
      `event: user_message\ndata: ${JSON.stringify({ message: params.userMsg, title: params.autoTitle })}\n\n`
    );
    subscriber.write(
      `event: job_started\ndata: ${JSON.stringify({ jobId, chatId: params.chatId, modelId: params.requestedModelId })}\n\n`
    );
    chatJobManager.attachSubscriber(jobId, subscriber, false);
    params.reqOnClose?.(() => {
      // Closing client socket only unsubscribes from live SSE; AI job keeps executing
      chatJobManager.detachSubscriber(jobId, subscriber);
    });
  }

  let lastDbSyncAt = 0;
  const syncProgressToDb = (force = false) => {
    if (runtime.status !== 'running') return;
    const now = Date.now();
    if (!force && now - lastDbSyncAt < 450) return;
    lastDbSyncAt = now;
    try {
      updateChatJobProgressRecord(jobId, {
        partialContent: runtime.partialContent,
        reasoning: runtime.reasoning,
        citations: runtime.citations,
        toolCalls: runtime.toolCalls,
      });
    } catch {
      // ignore transient DB sync error
    }
  };

  // Detached background execution — intentionally NOT tied to HTTP req/res lifetime
  void (async () => {
    try {
      const { signal } = runtime.abortController;
      if (signal.aborted || runtime.status !== 'running') return;

      // 1. Low-Latency Hybrid RAG Retrieval
      let citations: RagCitation[] = [];
      let ragPrompt = '';
      if (
        params.mergedConfig.collectionIds.length > 0 &&
        params.sanitizedUserPrompt.trim() &&
        !shouldSkipRagForTrivialQuery(params.sanitizedUserPrompt)
      ) {
        const [queryEmb] = await generateGeminiEmbeddings([params.sanitizedUserPrompt]);
        if (signal.aborted || runtime.status !== 'running') return;
        const hybrid = await searchKnowledgeHybrid({
          query: params.sanitizedUserPrompt,
          queryEmbedding: queryEmb,
          collectionIds: params.mergedConfig.collectionIds,
          topK: 4,
          maxContextTokens: 1600,
        });
        if (signal.aborted || runtime.status !== 'running') return;
        if (hybrid.matches.length > 0) {
          citations = hybrid.matches.map((m) => ({
            chunkId: m.id,
            documentId: m.documentId,
            documentName: m.documentName,
            collectionId: m.collectionId,
            collectionName: m.collectionName,
            chunkIndex: m.chunkIndex,
            score: m.score,
            excerpt: m.content.slice(0, 420),
          }));
          ragPrompt = buildRagPromptContext(hybrid.matches);
          chatJobManager.appendCitations(jobId, citations);
          syncProgressToDb(true);
        }
      }

      // 2. Inject active Skills & connected Read-Only Data Sources catalog into system prompt
      const skillsBlock = buildSkillsPromptBlock(params.mergedConfig.skillIds);
      const dataSourcesBlock = buildChatDataSourcesPromptBlock();
      let effectiveSystemPrompt = [
        params.mergedConfig.systemPrompt.trim(),
        skillsBlock.prompt,
        dataSourcesBlock,
        ragPrompt,
      ]
        .filter(Boolean)
        .join('\n\n');

      // 3. Build history window & run global Python Filter inlet()
      let history = params.historyMessages.slice(-20);

      const inletRes = await runGlobalFilterStage({
        stage: 'inlet',
        body: {
          model: params.requestedModelId,
          systemPrompt: effectiveSystemPrompt,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          params: params.mergedConfig.modelParams,
        },
        user: params.user,
      });
      if (signal.aborted || runtime.status !== 'running') return;

      if (Array.isArray(inletRes.body.messages)) {
        const filterMsgs = inletRes.body.messages as Array<{
          role: 'user' | 'assistant' | 'system';
          content: string;
        }>;
        history = filterMsgs.map((fm, idx) => ({
          role: fm.role,
          content: fm.content,
          attachments: history[idx]?.attachments,
        }));
      }
      if (typeof inletRes.body.systemPrompt === 'string') {
        effectiveSystemPrompt = inletRes.body.systemPrompt;
      }

      // 4. Execute either Python Pipe Function OR AI Provider Completion
      let rawContent = '';
      let reasoning: string | undefined;
      let toolCalls: ToolCallTrace[] = [];
      let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;

      if (params.isPipe && params.pipeFn) {
        const pipeRes = await executePythonFunctionIsolated({
          source: params.pipeFn.pythonCode,
          className: 'Pipe',
          methodName: 'pipe',
          body: {
            model: params.requestedModelId,
            systemPrompt: effectiveSystemPrompt,
            messages: history.map((m) => ({ role: m.role, content: m.content })),
            params: params.mergedConfig.modelParams,
          },
          user: {
            id: params.user.id,
            name: params.user.name,
            email: params.user.email,
            role: params.user.role,
          },
          valves: params.pipeFn.valves,
        });
        if (signal.aborted || runtime.status !== 'running') return;
        if (!pipeRes.ok) {
          throw new Error(pipeRes.error || 'Python Pipe execution failed.');
        }
        rawContent =
          typeof pipeRes.result === 'string'
            ? pipeRes.result
            : JSON.stringify(pipeRes.result, null, 2);
        chatJobManager.appendDelta(jobId, rawContent);
        syncProgressToDb(true);
      } else {
        const allTools = listAllTools();
        const nativeDataTools = getNativeDataConnectorTools();
        const activeTools = [
          ...allTools.filter((t) => t.enabled && params.mergedConfig.toolIds.includes(t.id)),
          ...nativeDataTools,
        ];

        const result = await runProviderCompletion({
          provider: params.provider!,
          modelId: params.effectiveBaseModelId,
          systemPrompt: effectiveSystemPrompt,
          history,
          tools: activeTools,
          userId: params.user.id,
          collectionIds: params.mergedConfig.collectionIds,
          modelParams: params.mergedConfig.modelParams,
          signal,
          callbacks: {
            onDelta: (delta) => {
              chatJobManager.appendDelta(jobId, delta);
              syncProgressToDb(false);
            },
            onToolCall: (trace) => {
              chatJobManager.appendToolCall(jobId, trace);
              syncProgressToDb(true);
            },
            onReasoning: (r) => {
              chatJobManager.setReasoning(jobId, r);
              syncProgressToDb(true);
            },
          },
        });
        if (signal.aborted || runtime.status !== 'running') return;
        rawContent = result.content || 'No text output was returned by the model.';
        reasoning = result.reasoning;
        toolCalls = result.toolCalls;
        usage = result.usage;
      }

      // 5. Output Guardrails + Output PII Masking + Global Python Filter outlet()
      const guardrailRules = listGuardrailRules();
      const piiRules = listPiiRules();
      const outputGuard = evaluateGuardrails(rawContent, guardrailRules, 'output');
      let finalContent = !outputGuard.allowed
        ? outputGuard.blockMessage || 'Response blocked by output guardrail policy.'
        : outputGuard.sanitizedText;

      const outputPii = applyPiiMasking(finalContent, piiRules, 'output');
      finalContent = outputPii.maskedText;

      const outletRes = await runGlobalFilterStage({
        stage: 'outlet',
        body: {
          model: params.requestedModelId,
          content: finalContent,
          messages: [
            ...history.map((m) => ({ role: m.role, content: m.content })),
            { role: 'assistant', content: finalContent },
          ],
        },
        user: params.user,
      });
      if (signal.aborted || runtime.status !== 'running') return;

      if (typeof outletRes.body.content === 'string') {
        finalContent = outletRes.body.content;
      }

      // 6. Compute & persist token usage telemetry
      const promptTokens =
        usage?.promptTokens ||
        estimateTokenCount(
          [effectiveSystemPrompt, ...history.map((m) => m.content)].join('\n')
        );
      const completionTokens = usage?.completionTokens || estimateTokenCount(finalContent);
      const totalTokens = usage?.totalTokens || promptTokens + completionTokens;
      const estimatedCostUsd = estimateCostUsd(promptTokens, completionTokens);
      const totalPiiRedactions = params.inputPiiRedactionCount + outputPii.redactionCount;
      const guardrailWarnings = [
        ...params.inputGuardHits.map((h) => `${h.ruleName} (${h.action})`),
        ...outputGuard.hits.map((h) => `${h.ruleName} (${h.action})`),
      ];

      recordUsageLog({
        userId: params.user.id,
        tenantId: params.user.tenantId,
        modelId: params.requestedModelId,
        providerId: params.effectiveProviderId,
        promptTokens,
        completionTokens,
        totalTokens,
        estimatedCostUsd,
        latencyMs: Date.now() - params.startedAt,
        status: !outputGuard.allowed ? 'blocked_guardrail' : 'ok',
        guardrailAction: guardrailWarnings.length > 0 ? guardrailWarnings.join('; ') : null,
        piiMaskedCount: totalPiiRedactions,
      });

      const governanceMeta: MessageGovernanceMeta = {
        promptTokens,
        completionTokens,
        totalTokens,
        estimatedCostUsd,
        piiMaskedCount: totalPiiRedactions,
        guardrailWarnings: guardrailWarnings.length > 0 ? guardrailWarnings : undefined,
        appliedSkills: skillsBlock.appliedNames.length > 0 ? skillsBlock.appliedNames : undefined,
        appliedFilters:
          [...inletRes.appliedFilters, ...outletRes.appliedFilters].length > 0
            ? [...inletRes.appliedFilters, ...outletRes.appliedFilters]
            : undefined,
      };

      const assistantMsg = appendChatMessage({
        chatId: params.chatId,
        role: 'assistant',
        content: finalContent,
        modelId: params.requestedModelId,
        reasoning,
        citations: citations.length > 0 ? citations : undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        governanceMeta,
      });

      chatJobManager.completeJob(jobId, assistantMsg);
      finishChatJobRecord(jobId, {
        status: 'completed',
        partialContent: finalContent,
        reasoning: reasoning || runtime.reasoning,
        citations,
        toolCalls,
        assistantMessageId: assistantMsg.id,
      });
    } catch (err) {
      if (runtime.status === 'stopped' || runtime.abortController.signal.aborted) {
        return;
      }
      const message = formatReadableJobError(err);
      recordUsageLog({
        userId: params.user.id,
        tenantId: params.user.tenantId,
        modelId: params.requestedModelId,
        providerId: params.effectiveProviderId,
        promptTokens: params.estimatedPromptTokens,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        latencyMs: Date.now() - params.startedAt,
        status: 'error',
      });
      chatJobManager.failJob(jobId, message);
      finishChatJobRecord(jobId, {
        status: 'failed',
        partialContent: runtime.partialContent,
        reasoning: runtime.reasoning,
        citations: runtime.citations,
        toolCalls: runtime.toolCalls,
        errorMessage: message,
      });
    }
  })();

  return jobId;
}
