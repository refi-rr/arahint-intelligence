import { getAuditCountsByCategoryOutcome, getAuditLogStats } from '../db/auditDb.ts';
import { getDb } from '../db/database.ts';
import { getKillSwitchConfig } from '../db/extensionsDb.ts';
import {
  formatHistogramFamily,
  formatMetricFamilies,
  runtimeMetrics,
  type MetricFamily,
  type MetricSample,
} from '../lib/prometheusMetrics.ts';
import { config } from '../config.ts';

function safeAll<T = Record<string, unknown>>(sql: string): T[] {
  try {
    return getDb().prepare(sql).all() as T[];
  } catch {
    return [];
  }
}

function safeGet<T = Record<string, unknown>>(sql: string): T | undefined {
  try {
    return getDb().prepare(sql).get() as T | undefined;
  } catch {
    return undefined;
  }
}

export function buildPrometheusExposition(): {
  prometheusText: string;
  summary: {
    scrapeEndpoint: string;
    requiresScrapeToken: boolean;
    generatedAt: string;
    uptimeSeconds: number;
    rssBytes: number;
    heapUsedBytes: number;
    httpTotalRequests: number;
    httpInFlight: number;
    llmTotalRequests: number;
    llmTotalTokens: number;
    llmEstimatedCostUsd: number;
    guardrailBlocks: number;
    piiRedactions: number;
    workflowExecutions: number;
    dataSourceQueries: number;
    auditEventsTotal: number;
  };
} {
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const uptimeSeconds = Math.floor(process.uptime());
  const killSwitch = getKillSwitchConfig();

  // 1. LLM usage & governance aggregations from SQLite
  const llmByModelStatus = safeAll<{
    model_id: string;
    provider_id: string;
    status: string;
    req_count: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost_usd: number;
    pii_masked: number;
  }>(
    `SELECT model_id, provider_id, status,
            COUNT(*) AS req_count,
            COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens,
            COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
            COALESCE(SUM(pii_masked_count), 0) AS pii_masked
     FROM usage_logs
     GROUP BY model_id, provider_id, status`
  );

  const llmReqSamples: MetricSample[] = [];
  const llmTokenSamples: MetricSample[] = [];
  const llmCostSamples: MetricSample[] = [];
  let llmTotalRequests = 0;
  let llmTotalTokens = 0;
  let llmEstimatedCostUsd = 0;
  let guardrailBlocks = 0;
  let piiRedactions = 0;

  const tokensByModel = new Map<string, { prompt: number; completion: number; total: number; cost: number }>();

  for (const r of llmByModelStatus) {
    const reqs = Number(r.req_count || 0);
    const pt = Number(r.prompt_tokens || 0);
    const ct = Number(r.completion_tokens || 0);
    const tt = Number(r.total_tokens || 0);
    const cost = Number(r.cost_usd || 0);
    const pii = Number(r.pii_masked || 0);

    llmTotalRequests += reqs;
    llmTotalTokens += tt;
    llmEstimatedCostUsd += cost;
    piiRedactions += pii;
    if (r.status === 'blocked_guardrail' || r.status === 'blocked_killswitch' || r.status === 'blocked_limit') {
      guardrailBlocks += reqs;
    }

    llmReqSamples.push({
      labels: { model: r.model_id || 'unknown', provider: r.provider_id || 'unknown', status: r.status || 'ok' },
      value: reqs,
    });

    const cur = tokensByModel.get(r.model_id) || { prompt: 0, completion: 0, total: 0, cost: 0 };
    cur.prompt += pt;
    cur.completion += ct;
    cur.total += tt;
    cur.cost += cost;
    tokensByModel.set(r.model_id, cur);
  }

  for (const [model, agg] of tokensByModel.entries()) {
    llmTokenSamples.push({ labels: { model, type: 'prompt' }, value: agg.prompt });
    llmTokenSamples.push({ labels: { model, type: 'completion' }, value: agg.completion });
    llmTokenSamples.push({ labels: { model, type: 'total' }, value: agg.total });
    llmCostSamples.push({ labels: { model }, value: Number(agg.cost.toFixed(6)) });
  }

  // 2. Workflows & Executions
  const wfCounts = safeAll<{ status: string; c: number }>('SELECT status, COUNT(*) AS c FROM workflows GROUP BY status');
  const wfExecCounts = safeAll<{ trigger_mode: string; status: string; c: number; total_ms: number }>(
    `SELECT trigger_mode, status, COUNT(*) AS c, COALESCE(SUM(duration_ms), 0) AS total_ms
     FROM workflow_executions GROUP BY trigger_mode, status`
  );
  let totalWfExecs = 0;
  let totalWfDurationSec = 0;
  const wfExecSamples: MetricSample[] = wfExecCounts.map((r) => {
    const c = Number(r.c || 0);
    totalWfExecs += c;
    totalWfDurationSec += Number(r.total_ms || 0) / 1000;
    return {
      labels: { trigger_mode: r.trigger_mode || 'manual', status: r.status || 'success' },
      value: c,
    };
  });

  // 3. Data Sources inventory & queries
  const dsInventory = safeAll<{ kind: string; last_status: string; c: number }>(
    'SELECT kind, last_status, COUNT(*) AS c FROM data_sources GROUP BY kind, last_status'
  );
  const dsQuerySamples = runtimeMetrics.getDataSourceQuerySamples();
  const dataSourceQueries = dsQuerySamples.reduce((acc, s) => acc + s.value, 0);

  // 4. Platform inventory
  const userRoles = safeAll<{ role: string; c: number }>('SELECT role, COUNT(*) AS c FROM users GROUP BY role');
  const tenantCount = Number(safeGet<{ c: number }>('SELECT COUNT(*) AS c FROM tenants')?.c || 0);
  const docCount = Number(safeGet<{ c: number }>('SELECT COUNT(*) AS c FROM documents')?.c || 0);
  const chunkCount = Number(safeGet<{ c: number }>('SELECT COUNT(*) AS c FROM document_chunks')?.c || 0);

  // 5. Audit Trail metrics
  const auditStats = getAuditLogStats();
  const auditGrouped = getAuditCountsByCategoryOutcome();

  const httpReqSamples = runtimeMetrics.getHttpRequestSamples();
  const httpTotalRequests = httpReqSamples.reduce((acc, s) => acc + s.value, 0);

  const families: MetricFamily[] = [
    {
      name: 'arahint_build_info',
      help: 'Arahint Intelligence host server runtime metadata',
      type: 'gauge',
      samples: [{ labels: { version: '1.2.0', node_version: process.version, runtime: 'host-express' }, value: 1 }],
    },
    {
      name: 'arahint_process_uptime_seconds',
      help: 'Host process uptime in seconds',
      type: 'gauge',
      samples: [{ value: uptimeSeconds }],
    },
    {
      name: 'arahint_process_resident_memory_bytes',
      help: 'Resident set size memory in bytes',
      type: 'gauge',
      samples: [{ value: mem.rss }],
    },
    {
      name: 'arahint_nodejs_heap_used_bytes',
      help: 'Node.js V8 heap used in bytes',
      type: 'gauge',
      samples: [{ value: mem.heapUsed }],
    },
    {
      name: 'arahint_nodejs_heap_total_bytes',
      help: 'Node.js V8 heap total in bytes',
      type: 'gauge',
      samples: [{ value: mem.heapTotal }],
    },
    {
      name: 'arahint_process_cpu_user_seconds_total',
      help: 'Total user CPU time spent in seconds',
      type: 'counter',
      samples: [{ value: Number((cpu.user / 1_000_000).toFixed(4)) }],
    },
    {
      name: 'arahint_process_cpu_system_seconds_total',
      help: 'Total system CPU time spent in seconds',
      type: 'counter',
      samples: [{ value: Number((cpu.system / 1_000_000).toFixed(4)) }],
    },
    {
      name: 'arahint_http_requests_in_flight',
      help: 'Current number of in-flight HTTP API requests',
      type: 'gauge',
      samples: [{ value: runtimeMetrics.getHttpInFlight() }],
    },
    {
      name: 'arahint_http_requests_total',
      help: 'Total HTTP API requests handled by Arahint Intelligence',
      type: 'counter',
      samples: httpReqSamples,
    },
    {
      name: 'arahint_llm_requests_total',
      help: 'Total LLM inference requests grouped by model, provider, and status',
      type: 'counter',
      samples: llmReqSamples,
    },
    {
      name: 'arahint_llm_tokens_total',
      help: 'Total LLM tokens consumed grouped by model and token type',
      type: 'counter',
      samples: llmTokenSamples,
    },
    {
      name: 'arahint_llm_estimated_cost_usd_total',
      help: 'Cumulative estimated LLM spend in USD grouped by model',
      type: 'counter',
      samples: llmCostSamples,
    },
    {
      name: 'arahint_governance_guardrail_blocks_total',
      help: 'Total AI requests blocked by guardrails, quotas, or kill switch',
      type: 'counter',
      samples: [{ value: guardrailBlocks }],
    },
    {
      name: 'arahint_governance_pii_redactions_total',
      help: 'Total sensitive PII spans automatically masked across inputs and outputs',
      type: 'counter',
      samples: [{ value: piiRedactions }],
    },
    {
      name: 'arahint_governance_kill_switch_active',
      help: 'Whether the global emergency AI Kill Switch is active (1 = active, 0 = normal)',
      type: 'gauge',
      samples: [
        { labels: { scope: 'global' }, value: killSwitch.globalEnabled ? 1 : 0 },
        { labels: { scope: 'blocked_providers' }, value: killSwitch.blockedProviderIds.length },
        { labels: { scope: 'blocked_models' }, value: killSwitch.blockedModelIds.length },
      ],
    },
    {
      name: 'arahint_workflows_total',
      help: 'Total automation workflows configured on the host server',
      type: 'gauge',
      samples: wfCounts.map((r) => ({ labels: { status: r.status }, value: Number(r.c) })),
    },
    {
      name: 'arahint_workflow_executions_total',
      help: 'Total automation workflow executions grouped by trigger mode and outcome',
      type: 'counter',
      samples: wfExecSamples,
    },
    {
      name: 'arahint_workflow_execution_duration_seconds_sum',
      help: 'Cumulative workflow execution wall-clock duration in seconds',
      type: 'counter',
      samples: [{ value: Number(totalWfDurationSec.toFixed(4)) }],
    },
    {
      name: 'arahint_datasources_total',
      help: 'Total configured read-only database and REST API connectors',
      type: 'gauge',
      samples: dsInventory.map((r) => ({
        labels: { kind: r.kind, status: r.last_status || 'untested' },
        value: Number(r.c),
      })),
    },
    {
      name: 'arahint_datasource_queries_total',
      help: 'Total read-only database and API connector queries executed (including blocked writes)',
      type: 'counter',
      samples: dsQuerySamples,
    },
    {
      name: 'arahint_users_total',
      help: 'Total workspace users grouped by role',
      type: 'gauge',
      samples: userRoles.map((r) => ({ labels: { role: r.role }, value: Number(r.c) })),
    },
    {
      name: 'arahint_tenants_total',
      help: 'Total provisioned enterprise tenants',
      type: 'gauge',
      samples: [{ value: tenantCount }],
    },
    {
      name: 'arahint_knowledge_documents_total',
      help: 'Total indexed RAG documents',
      type: 'gauge',
      samples: [{ value: docCount }],
    },
    {
      name: 'arahint_knowledge_chunks_total',
      help: 'Total searchable RAG document chunks',
      type: 'gauge',
      samples: [{ value: chunkCount }],
    },
    {
      name: 'arahint_audit_events_total',
      help: 'Total application audit trail events grouped by category and outcome',
      type: 'counter',
      samples: auditGrouped.map((r) => ({
        labels: { category: r.category, outcome: r.outcome },
        value: r.count,
      })),
    },
  ];

  const textBlocks = [
    formatMetricFamilies(families),
    formatHistogramFamily({
      name: 'arahint_http_request_duration_seconds',
      help: 'HTTP API request latency distribution in seconds',
      snapshot: runtimeMetrics.getHttpDurationSnapshot(),
    }),
    formatHistogramFamily({
      name: 'arahint_datasource_query_duration_seconds',
      help: 'Read-only data source query execution latency in seconds',
      snapshot: runtimeMetrics.getDataSourceDurationSnapshot(),
    }),
  ];

  return {
    prometheusText: textBlocks.join('\n'),
    summary: {
      scrapeEndpoint: '/metrics',
      requiresScrapeToken: Boolean(config.prometheusScrapeToken),
      generatedAt: new Date().toISOString(),
      uptimeSeconds,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      httpTotalRequests,
      httpInFlight: runtimeMetrics.getHttpInFlight(),
      llmTotalRequests,
      llmTotalTokens,
      llmEstimatedCostUsd: Number(llmEstimatedCostUsd.toFixed(6)),
      guardrailBlocks,
      piiRedactions,
      workflowExecutions: totalWfExecs,
      dataSourceQueries,
      auditEventsTotal: auditStats.totalEvents,
    },
  };
}
