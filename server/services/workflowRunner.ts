import {
  findUserById,
  getModelProfileById,
  getProviderByIdAny,
  getSearchableChunks,
  listAllProviders,
  listUsers,
} from '../db/database.ts';
import {
  getFunctionBySlug,
  getKillSwitchConfig,
  getQuotaUsageSnapshot,
  listGuardrailRules,
  listPiiRules,
  listSkills,
  listTokenLimits,
  recordUsageLog,
} from '../db/extensionsDb.ts';
import { getDataSourceById, listDataSources } from '../db/dataSourcesDb.ts';
import {
  listScheduledActiveWorkflows,
  recordWorkflowExecution,
} from '../db/workflowsDb.ts';
import {
  applyPiiMasking,
  checkTokenQuota,
  estimateCostUsd,
  estimateTokenCount,
  evaluateGuardrails,
  evaluateKillSwitch,
} from '../lib/governanceEngine.ts';
import { executePythonFunctionIsolated } from '../lib/pythonFunctionEngine.ts';
import { buildRagPromptContext, rankChunks } from '../lib/ragEngine.ts';
import {
  executeWorkflowGraph,
  runIsolatedWorkflowPython,
  type WorkflowRuntimeAdapters,
} from '../lib/workflowEngine.ts';
import type {
  ModelParameters,
  SkillRecord,
  UserRecord,
  WorkflowExecutionRecord,
  WorkflowRecord,
} from '../types.ts';
import { runSmartDataQuery } from './dataIntentRouter.ts';
import { executeReadOnlyApiOnSource, executeReadOnlySqlOnSource } from './dataSourceExecutor.ts';
import {
  executeReadOnlyElasticsearch,
  executeReadOnlyGraphql,
  executeReadOnlyMongo,
  executeReadOnlyPrometheus,
  executeReadOnlyRedis,
  executeReadOnlyS3DataLake,
} from './multiStackExecutor.ts';
import { runProviderCompletion } from './providers.ts';

function buildSkillsBlock(skills: SkillRecord[]): string {
  if (skills.length === 0) return '';
  return skills
    .map((s) => `### Skill: ${s.name}\n${s.instructions.trim()}`)
    .join('\n\n');
}

function resolveActingUser(actorUserId?: string): UserRecord {
  if (actorUserId) {
    const found = findUserById(actorUserId);
    if (found) return found;
  }
  const all = listUsers();
  const admin = all.find((u) => u.role === 'admin') || all[0];
  if (admin) return admin;
  return {
    id: 'system',
    name: 'Arahint Automation',
    email: 'automation@arahint.local',
    passwordHash: '',
    role: 'admin',
    tenantId: null,
    allowedModelIds: [],
    createdAt: new Date().toISOString(),
  };
}

export async function runHostWorkflow(params: {
  workflow: WorkflowRecord;
  triggerInput: Record<string, unknown>;
  triggerMode: 'manual' | 'webhook' | 'schedule' | 'api';
  actorUserId?: string;
  actorLabel?: string;
}): Promise<WorkflowExecutionRecord> {
  const startedAtIso = new Date().toISOString();
  const actor = resolveActingUser(params.actorUserId || params.workflow.ownerId);

  const adapters: WorkflowRuntimeAdapters = {
    async runPiiGuardrail({ text, direction }) {
      const piiRules = listPiiRules();
      const guardrailRules = listGuardrailRules();
      const piiRes = applyPiiMasking(text, piiRules, direction);
      const grRes = evaluateGuardrails(piiRes.maskedText, guardrailRules, direction);
      return {
        originalText: text,
        maskedText: grRes.sanitizedText,
        redactionCount: piiRes.redactionCount,
        guardrailAllowed: grRes.allowed,
        blockMessage: grRes.blockMessage || null,
        hits: grRes.hits.map((h) => ({
          ruleName: h.ruleName,
          action: h.action,
          matchedSnippet: h.matchedSnippet,
        })),
      };
    },

    async runRagSearch({ query, collectionIds, topK }) {
      const chunks = getSearchableChunks(collectionIds.length > 0 ? collectionIds : undefined);
      const matches = rankChunks(query, chunks, null, topK);
      return {
        query,
        count: matches.length,
        results: matches.map((m) => ({
          documentName: m.documentName,
          collectionName: m.collectionName,
          chunkIndex: m.chunkIndex,
          score: m.score,
          content: m.content,
        })),
        contextText: buildRagPromptContext(matches),
      };
    },

    async runPythonCode({ code, data, trigger }) {
      return runIsolatedWorkflowPython({ code, data, trigger });
    },

    async runDataSourceQuery({ mode, question, sourceId, query, endpointPath }) {
      const publicUser = {
        id: actor.id,
        name: actor.name,
        email: actor.email,
        role: actor.role,
        tenantId: actor.tenantId,
        allowedModelIds: actor.allowedModelIds,
        createdAt: actor.createdAt,
      };
      const dsActor = {
        userId: actor.id,
        email: actor.email,
        role: actor.role,
        tenantId: actor.tenantId,
      };

      if (mode === 'smart_intent') {
        const q = question || 'berapa revenue saya minggu ini?';
        const res = await runSmartDataQuery({ question: q, user: publicUser });
        const firstRows = res.executions.find((e) => e.status === 'ok' && e.rows.length > 0)?.rows || [];
        return {
          dataAnswer: res.answer,
          dataIntent: res.intent.domain,
          dataTimeframe: res.intent.timeframeLabel,
          dataSourceCount: res.executions.length,
          dataRows: firstRows.slice(0, 25),
          dataSummaryMetric:
            typeof firstRows[0]?.total_revenue === 'number'
              ? firstRows[0].total_revenue
              : firstRows.length,
        };
      }

      const source =
        (sourceId ? getDataSourceById(sourceId) : null) ||
        listDataSources().find((s) => s.enabled);
      if (!source) {
        throw new Error('No enabled Data Source found for workflow query node.');
      }

      if (source.kind === 'rest_api') {
        const out = await executeReadOnlyApiOnSource({
          source,
          endpointPath: endpointPath || source.endpoints[0]?.path || '',
          actor: dsActor,
        });
        if (out.status !== 'ok') throw new Error(out.error || 'REST API query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataPayload: out.data };
      }
      if (source.kind === 'prometheus') {
        const out = await executeReadOnlyPrometheus({
          source,
          promql: query || 'arahint_http_requests_total',
          actor: dsActor,
        });
        if (out.status !== 'ok') throw new Error(out.error || 'Prometheus query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataRowCount: out.rowCount };
      }
      if (source.kind === 'graphql') {
        const out = await executeReadOnlyGraphql({ source, query: query || '', actor: dsActor });
        if (out.status !== 'ok') throw new Error(out.error || 'GraphQL query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataRowCount: out.rowCount };
      }
      if (source.kind === 'redis') {
        const out = await executeReadOnlyRedis({ source, rawCommand: query || 'DBSIZE', actor: dsActor });
        if (out.status !== 'ok') throw new Error(out.error || 'Redis query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataPayload: out.data };
      }
      if (source.kind === 'elasticsearch') {
        const out = await executeReadOnlyElasticsearch({
          source,
          endpointPath: endpointPath || '/_cat/indices?format=json',
          actor: dsActor,
        });
        if (out.status !== 'ok') throw new Error(out.error || 'Elasticsearch query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataRowCount: out.rowCount };
      }
      if (source.kind === 'mongodb') {
        const parsed = JSON.parse(query || '{}') as Record<string, unknown>;
        const out = await executeReadOnlyMongo({
          source,
          payload: {
            collection: String(parsed.collection || ''),
            operation: parsed.operation ? String(parsed.operation) : 'find',
            filter: parsed.filter as Record<string, unknown> | undefined,
            pipeline: parsed.pipeline as Array<Record<string, unknown>> | undefined,
          },
          actor: dsActor,
        });
        if (out.status !== 'ok') throw new Error(out.error || 'MongoDB query failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataRowCount: out.rowCount };
      }
      if (source.kind === 's3_datalake') {
        const out = await executeReadOnlyS3DataLake({
          source,
          prefixOrKey: endpointPath || query || '',
          actor: dsActor,
        });
        if (out.status !== 'ok') throw new Error(out.error || 'S3 Data Lake read failed.');
        return { dataSource: source.name, dataEngine: source.kind, dataRows: out.rows, dataRowCount: out.rowCount };
      }

      const sqlOut = await executeReadOnlySqlOnSource({
        source,
        rawSql: query || 'SELECT 1 AS ok',
        actor: dsActor,
      });
      if (sqlOut.status !== 'ok') throw new Error(sqlOut.error || 'Read-only SQL query failed.');
      return {
        dataSource: source.name,
        dataEngine: source.kind,
        dataRows: sqlOut.rows,
        dataRowCount: sqlOut.rowCount,
      };
    },

    async runAiAgent({
      modelId,
      systemPrompt,
      prompt,
      temperature,
      maxTokens,
      reasoningEffort,
      skillIds,
      collectionIds,
    }) {
      const reqStart = Date.now();
      const killSwitch = getKillSwitchConfig();
      const profile = getModelProfileById(modelId);
      const targetModelId = profile ? profile.baseModelId : modelId;
      const isPipe = targetModelId.startsWith('pipe:');
      const targetProviderId = isPipe
        ? 'pipe-function'
        : profile?.providerId || listAllProviders().find((p) => p.enabled)?.id || '';

      const ksDecision = evaluateKillSwitch({
        config: killSwitch,
        userRole: actor.role,
        providerId: targetProviderId,
        modelId,
        baseModelId: targetModelId,
      });
      if (ksDecision.blocked) {
        recordUsageLog({
          userId: actor.id,
          tenantId: actor.tenantId,
          modelId,
          providerId: targetProviderId || 'unknown',
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - reqStart,
          status: 'blocked_killswitch',
          guardrailAction: 'killswitch',
          piiMaskedCount: 0,
        });
        throw new Error(ksDecision.reason || 'AI Kill Switch is active.');
      }

      // Apply live input PII masking + Guardrails
      const piiRules = listPiiRules();
      const guardrailRules = listGuardrailRules();
      const piiIn = applyPiiMasking(prompt, piiRules, 'input');
      const grIn = evaluateGuardrails(piiIn.maskedText, guardrailRules, 'input');
      if (!grIn.allowed) {
        const blockedTokens = estimateTokenCount(prompt);
        recordUsageLog({
          userId: actor.id,
          tenantId: actor.tenantId,
          modelId,
          providerId: targetProviderId || 'unknown',
          promptTokens: blockedTokens,
          completionTokens: 0,
          totalTokens: blockedTokens,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - reqStart,
          status: 'blocked_guardrail',
          guardrailAction: 'block',
          piiMaskedCount: piiIn.redactionCount,
        });
        throw new Error(grIn.blockMessage || 'Blocked by input guardrail policy.');
      }

      // Check token quota
      const estPromptTokens = estimateTokenCount(grIn.sanitizedText + systemPrompt);
      const limits = listTokenLimits();
      const usage = getQuotaUsageSnapshot(actor.id, actor.tenantId);
      const quota = checkTokenQuota({
        limits,
        userId: actor.id,
        tenantId: actor.tenantId,
        estimatedRequestTokens: estPromptTokens + (maxTokens || 512),
        usage,
      });
      if (!quota.allowed) {
        recordUsageLog({
          userId: actor.id,
          tenantId: actor.tenantId,
          modelId,
          providerId: targetProviderId || 'unknown',
          promptTokens: estPromptTokens,
          completionTokens: 0,
          totalTokens: estPromptTokens,
          estimatedCostUsd: 0,
          latencyMs: Date.now() - reqStart,
          status: 'blocked_limit',
          guardrailAction: 'limit',
          piiMaskedCount: piiIn.redactionCount,
        });
        throw new Error(quota.reason || 'Token usage limit exceeded.');
      }

      // Build combined system prompt with Skills + RAG
      const allSkills = listSkills().filter((s) => s.enabled);
      const effectiveSkillIds = Array.from(
        new Set([...(profile?.skillIds || []), ...(skillIds || [])])
      );
      const activeSkills = allSkills.filter((s) => effectiveSkillIds.includes(s.id));
      const skillsBlock = buildSkillsBlock(activeSkills);

      const effectiveCollections = Array.from(
        new Set([...(profile?.knowledgeIds || []), ...(collectionIds || [])])
      );
      let ragBlock = '';
      if (effectiveCollections.length > 0) {
        const chunks = getSearchableChunks(effectiveCollections);
        const matches = rankChunks(grIn.sanitizedText, chunks, null, 4);
        ragBlock = buildRagPromptContext(matches);
      }

      const fullSystemPrompt = [profile?.systemPrompt || '', systemPrompt, skillsBlock, ragBlock]
        .filter((s) => s.trim())
        .join('\n\n');

      let replyText = '';
      let reasoningText = '';
      let promptTokens = estPromptTokens;
      let completionTokens = 0;

      if (isPipe) {
        const slug = targetModelId.slice('pipe:'.length);
        const fn = getFunctionBySlug(slug);
        if (!fn || !fn.enabled || fn.type !== 'pipe') {
          throw new Error(`Python Pipe function "${slug}" not found or disabled.`);
        }
        const pipeRes = await executePythonFunctionIsolated({
          source: fn.pythonCode,
          className: 'Pipe',
          methodName: 'pipe',
          body: {
            model: targetModelId,
            messages: [
              ...(fullSystemPrompt ? [{ role: 'system', content: fullSystemPrompt }] : []),
              { role: 'user', content: grIn.sanitizedText },
            ],
          },
          user: { id: actor.id, name: actor.name, email: actor.email, role: actor.role },
          valves: fn.valves,
        });
        if (!pipeRes.ok) {
          throw new Error(pipeRes.error || 'Python Pipe execution failed.');
        }
        replyText =
          typeof pipeRes.result === 'string'
            ? pipeRes.result
            : JSON.stringify(pipeRes.result, null, 2);
        completionTokens = estimateTokenCount(replyText);
      } else {
        const provider = getProviderByIdAny(targetProviderId);
        if (!provider || !provider.enabled) {
          throw new Error('Selected AI provider is not configured or disabled.');
        }
        const modelParams: ModelParameters = {
          ...(profile?.modelParams || {}),
          ...(temperature !== undefined ? { temperature } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
          ...(reasoningEffort
            ? { reasoningEffort: reasoningEffort as ModelParameters['reasoningEffort'] }
            : {}),
        };
        const completion = await runProviderCompletion({
          provider,
          modelId: targetModelId,
          systemPrompt: fullSystemPrompt,
          history: [{ role: 'user', content: grIn.sanitizedText }],
          tools: [],
          userId: actor.id,
          collectionIds: effectiveCollections,
          modelParams,
          callbacks: {
            onDelta: () => {},
            onToolCall: () => {},
          },
        });
        replyText = completion.content;
        reasoningText = completion.reasoning || '';
        promptTokens = completion.usage?.promptTokens ?? estPromptTokens;
        completionTokens = completion.usage?.completionTokens ?? estimateTokenCount(replyText);
      }

      // Output Guardrail + PII Masking
      const piiOut = applyPiiMasking(replyText, piiRules, 'output');
      const grOut = evaluateGuardrails(piiOut.maskedText, guardrailRules, 'output');
      const finalText = grOut.allowed
        ? grOut.sanitizedText
        : grOut.blockMessage || '[Output blocked by governance guardrail]';

      recordUsageLog({
        userId: actor.id,
        tenantId: actor.tenantId,
        modelId,
        providerId: targetProviderId || 'pipe-function',
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: estimateCostUsd(promptTokens, completionTokens),
        latencyMs: Date.now() - reqStart,
        status: grOut.allowed ? 'ok' : 'blocked_guardrail',
        guardrailAction: grOut.allowed ? null : 'block',
        piiMaskedCount: piiIn.redactionCount + piiOut.redactionCount,
      });

      return {
        text: finalText,
        modelId,
        tokens: promptTokens + completionTokens,
        ...(reasoningText ? { reasoning: reasoningText } : {}),
      };
    },
  };

  const result = await executeWorkflowGraph({
    nodes: params.workflow.nodes,
    edges: params.workflow.edges,
    triggerInput: params.triggerInput,
    adapters,
  });

  return recordWorkflowExecution({
    workflowId: params.workflow.id,
    workflowName: params.workflow.name,
    triggeredBy: params.actorLabel || actor.name || 'System',
    triggerMode: params.triggerMode,
    status: result.status,
    input: params.triggerInput,
    output: result.output,
    nodeRuns: result.nodeRuns,
    errorMessage: result.errorMessage,
    durationMs: result.durationMs,
    startedAt: startedAtIso,
    finishedAt: new Date().toISOString(),
  });
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
const runningScheduledIds = new Set<string>();

/**
 * Starts the host-native background scheduler for active scheduled workflows.
 */
export function startWorkflowScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    try {
      const now = Date.now();
      const workflows = listScheduledActiveWorkflows();
      for (const wf of workflows) {
        if (wf.scheduleMinutes <= 0 || runningScheduledIds.has(wf.id)) continue;
        const lastMs = wf.lastRunAt ? Date.parse(wf.lastRunAt) : 0;
        const intervalMs = wf.scheduleMinutes * 60 * 1000;
        if (!lastMs || now - lastMs >= intervalMs) {
          runningScheduledIds.add(wf.id);
          void runHostWorkflow({
            workflow: wf,
            triggerInput: { scheduledAt: new Date(now).toISOString() },
            triggerMode: 'schedule',
            actorUserId: wf.ownerId,
            actorLabel: 'Host Scheduler',
          })
            .catch(() => {
              // Execution error already recorded in workflow_executions
            })
            .finally(() => {
              runningScheduledIds.delete(wf.id);
            });
        }
      }
    } catch {
      // Keep scheduler alive on transient DB errors
    }
  }, 30_000);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}
