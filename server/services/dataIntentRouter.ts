import { listDataSources } from '../db/dataSourcesDb.ts';
import {
  buildReadOnlyQueryPlan,
  classifyDataIntent,
  formatIdr,
  rankDataSourcesForIntent,
  type DataSourceCatalogEntry,
} from '../lib/dataIntentEngine.ts';
import type { DataSourceKind, PublicUser, ToolDefinitionRecord } from '../types.ts';
import {
  executeReadOnlyApiOnSource,
  executeReadOnlySqlOnSource,
  type DataActorContext,
} from './dataSourceExecutor.ts';
import { executeReadOnlyPrometheus } from './multiStackExecutor.ts';

export interface SmartDataQueryExecution {
  sourceId: string;
  sourceName: string;
  kind: DataSourceKind;
  rationale: string;
  sql?: string;
  endpointPath?: string;
  status: 'ok' | 'blocked_write' | 'error';
  durationMs: number;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
  rawData?: unknown;
  error?: string;
}

export interface SmartDataQueryResponse {
  question: string;
  intent: {
    language: 'id' | 'en';
    domain: string;
    timeframe: string;
    timeframeLabel: string;
    aggregation: string;
    keywords: string[];
    confidence: number;
    reasoning: string;
    usedLlmPlanner: boolean;
  };
  selectedSources: Array<{
    sourceId: string;
    sourceName: string;
    kind: DataSourceKind;
    score: number;
    matchedSignals: string[];
  }>;
  executions: SmartDataQueryExecution[];
  answer: string;
  durationMs: number;
}

function toCatalogEntries(): DataSourceCatalogEntry[] {
  return listDataSources()
    .filter((s) => s.enabled)
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      description: s.description,
      tags: s.tags,
      schemaSummary: s.schemaSummary,
      tables: s.tables.map((t) => ({ name: t.name, columns: t.columns })),
      endpoints: s.endpoints.map((e) => ({ path: e.path, description: e.description })),
      enabled: s.enabled,
    }));
}

function synthesizeExecutiveAnswer(
  intent: ReturnType<typeof classifyDataIntent>,
  executions: SmartDataQueryExecution[]
): string {
  const okRuns = executions.filter((e) => e.status === 'ok');
  if (okRuns.length === 0) {
    return intent.language === 'id'
      ? 'Tidak ada sumber data aktif yang berhasil mengembalikan data untuk pertanyaan tersebut.'
      : 'No connected read-only data sources returned results for that question.';
  }

  const parts: string[] = [];

  for (const run of okRuns) {
    if (run.kind !== 'rest_api' && run.rows.length > 0) {
      const first = run.rows[0];
      if (typeof first.total_revenue === 'number' && typeof first.total_orders === 'number') {
        const rev = formatIdr(first.total_revenue);
        const avg = typeof first.avg_order_value === 'number' ? formatIdr(first.avg_order_value) : null;
        if (intent.language === 'id') {
          parts.push(
            `Dari **${run.sourceName}** (${intent.timeframeLabel}): total revenue sebesar **${rev}** dari **${first.total_orders} pesanan**${avg ? ` (rata-rata ${avg}/order)` : ''}.`
          );
        } else {
          parts.push(
            `From **${run.sourceName}** (${intent.timeframeLabel}): total revenue is **${rev}** across **${first.total_orders} orders**${avg ? ` (avg ${avg}/order)` : ''}.`
          );
        }
        continue;
      }

      if (intent.domain === 'invoices') {
        const lines = run.rows.map(
          (r) =>
            `${String(r.payment_status)}: ${Number(r.invoice_count || 0)} invoice (${formatIdr(Number(r.total_amount_idr || 0))})`
        );
        parts.push(
          intent.language === 'id'
            ? `Ringkasan tagihan dari **${run.sourceName}**: ${lines.join(' · ')}.`
            : `Invoice summary from **${run.sourceName}**: ${lines.join(' · ')}.`
        );
        continue;
      }

      if (intent.domain === 'customers') {
        const top = run.rows
          .slice(0, 3)
          .map((r) => `${String(r.company_name)} (${formatIdr(Number(r.mrr_idr || 0))}/bln)`);
        parts.push(
          intent.language === 'id'
            ? `Pelanggan teratas dari **${run.sourceName}**: ${top.join(', ')}.`
            : `Top accounts from **${run.sourceName}**: ${top.join(', ')}.`
        );
        continue;
      }

      if (intent.domain === 'support_tickets') {
        const total = run.rows.reduce((sum, r) => sum + Number(r.ticket_count || 0), 0);
        parts.push(
          intent.language === 'id'
            ? `Analisis tiket dari **${run.sourceName}**: ditemukan **${total} tiket** terkelompok berdasarkan prioritas & status SLA.`
            : `Support ticket analysis from **${run.sourceName}**: **${total} tickets** grouped by priority and SLA status.`
        );
        continue;
      }

      if (run.kind === 'prometheus') {
        const totalSum = run.rows.reduce((acc, r) => acc + (Number(r.value) || 0), 0);
        parts.push(
          intent.language === 'id'
            ? `Metrik live dari **${run.sourceName}** (\`${run.endpointPath || 'PromQL'}\`): ditemukan **${run.rowCount} seri aktif** (akumulasi nilai: **${totalSum.toLocaleString('id-ID')}**).`
            : `Live metrics from **${run.sourceName}** (\`${run.endpointPath || 'PromQL'}\`): **${run.rowCount} active series** (aggregate value: **${totalSum.toLocaleString('en-US')}**).`
        );
        continue;
      }

      parts.push(
        intent.language === 'id'
          ? `Query read-only pada **${run.sourceName}** mengembalikan **${run.rowCount} baris** data.`
          : `Read-only query on **${run.sourceName}** returned **${run.rowCount} rows**.`
      );
    } else if (run.kind === 'rest_api' && run.rawData && typeof run.rawData === 'object') {
      const data = run.rawData as Record<string, unknown>;
      if (typeof data.this_week_net_revenue_idr === 'number') {
        const wow =
          typeof data.week_over_week_growth_pct === 'number'
            ? `${data.week_over_week_growth_pct >= 0 ? '+' : ''}${data.week_over_week_growth_pct}% WoW`
            : '';
        parts.push(
          intent.language === 'id'
            ? `Konfirmasi live dari **${run.sourceName}** (\`GET ${run.endpointPath}\`): revenue minggu ini **${formatIdr(data.this_week_net_revenue_idr)}** (${wow} dibanding minggu lalu ${formatIdr(Number(data.last_week_net_revenue_idr || 0))}).`
            : `Live confirmation from **${run.sourceName}** (\`GET ${run.endpointPath}\`): this week's revenue is **${formatIdr(data.this_week_net_revenue_idr)}** (${wow} vs last week ${formatIdr(Number(data.last_week_net_revenue_idr || 0))}).`
        );
      } else {
        parts.push(
          intent.language === 'id'
            ? `Data tambahan diambil dari **${run.sourceName}** (\`GET ${run.endpointPath}\`).`
            : `Supplementary data retrieved from **${run.sourceName}** (\`GET ${run.endpointPath}\`).`
        );
      }
    }
  }

  return parts.join('\n\n');
}

/**
 * Full Intent-to-Data-Source Router:
 * 1. Defines user intent (metric domain, timeframe, aggregation, language)
 * 2. Ranks all connected Read-Only Databases & REST APIs by schema & domain relevance
 * 3. Executes strictly Read-Only SQL & GET API calls with full audit logging
 * 4. Returns transparent execution trace + synthesized natural-language answer
 */
export async function runSmartDataQuery(params: {
  question: string;
  user: PublicUser;
  requestId?: string;
}): Promise<SmartDataQueryResponse> {
  const started = Date.now();
  const intent = classifyDataIntent(params.question);
  const allSources = listDataSources().filter((s) => s.enabled);
  const catalog = toCatalogEntries();
  const ranked = rankDataSourcesForIntent(intent, catalog);
  const plan = buildReadOnlyQueryPlan(intent, ranked);

  const actor: DataActorContext = {
    userId: params.user.id,
    email: params.user.email,
    role: params.user.role,
    tenantId: params.user.tenantId,
    requestId: params.requestId,
  };

  const executions: SmartDataQueryExecution[] = [];
  for (const step of plan) {
    const source = allSources.find((s) => s.id === step.sourceId);
    if (!source) continue;

    if (step.kind === 'rest_api' && step.endpointPath) {
      const res = await executeReadOnlyApiOnSource({
        source,
        endpointPath: step.endpointPath,
        queryParams: step.queryParams,
        actor,
      });
      executions.push({
        sourceId: source.id,
        sourceName: source.name,
        kind: source.kind,
        rationale: step.rationale,
        endpointPath: step.endpointPath,
        status: res.status === 'ok' ? 'ok' : 'error',
        durationMs: res.durationMs,
        rowCount: Array.isArray(res.data) ? res.data.length : res.data ? 1 : 0,
        rows: Array.isArray(res.data)
          ? (res.data as Array<Record<string, unknown>>).slice(0, 50)
          : res.data && typeof res.data === 'object'
            ? [res.data as Record<string, unknown>]
            : [],
        rawData: res.data,
        error: res.error,
      });
    } else if (step.kind === 'prometheus' && step.promql) {
      const res = await executeReadOnlyPrometheus({
        source,
        promql: step.promql,
        actor,
      });
      executions.push({
        sourceId: source.id,
        sourceName: source.name,
        kind: source.kind,
        rationale: step.rationale,
        endpointPath: step.promql,
        status: res.status,
        durationMs: res.durationMs,
        rowCount: res.rowCount,
        rows: res.rows,
        rawData: res.data,
        error: res.error,
      });
    } else if (step.sql) {
      const res = await executeReadOnlySqlOnSource({
        source,
        rawSql: step.sql,
        actor,
      });
      executions.push({
        sourceId: source.id,
        sourceName: source.name,
        kind: source.kind,
        rationale: step.rationale,
        sql: res.executedSql,
        status: res.status,
        durationMs: res.durationMs,
        rowCount: res.rowCount,
        rows: res.rows,
        error: res.error,
      });
    }
  }

  return {
    question: params.question,
    intent: {
      ...intent,
      usedLlmPlanner: false,
    },
    selectedSources: ranked.slice(0, 3).map((m) => ({
      sourceId: m.source.id,
      sourceName: m.source.name,
      kind: m.source.kind,
      score: m.score,
      matchedSignals: m.matchedSignals,
    })),
    executions,
    answer: synthesizeExecutiveAnswer(intent, executions),
    durationMs: Date.now() - started,
  };
}

export function getEnabledDataSourceHints(): string[] {
  const sources = listDataSources().filter((s) => s.enabled);
  const hints: string[] = [];
  for (const s of sources) {
    if (s.name) hints.push(s.name);
    for (const tag of s.tags || []) {
      if (tag) hints.push(tag);
    }
    for (const t of s.tables || []) {
      if (t.name) hints.push(t.name);
    }
  }
  return hints;
}

/**
 * Generates compact system prompt context describing all active Read-Only Databases & APIs
 * so any Chat LLM can define user intent and call the right read-only data tool automatically.
 */
export function buildChatDataSourcesPromptBlock(): string {
  const sources = listDataSources().filter((s) => s.enabled);
  if (sources.length === 0) return '';

  const lines = sources.map((s) => {
    if (s.kind === 'rest_api') {
      const eps = s.endpoints.map((e) => `GET ${e.path} (${e.description})`).join('; ');
      return `- [id="${s.id}"] ${s.name} (REST API, Read-Only GET): ${s.description}. Endpoints: ${eps}`;
    }
    return `- [id="${s.id}"] ${s.name} (${s.kind.toUpperCase()}, STRICT Read-Only SQL): ${s.description}. Schema: ${s.schemaSummary}`;
  });

  return [
    'Connected Enterprise Data Sources (STRICT Read-Only):',
    'When the user asks business or operational data questions (e.g. revenue, sales, orders, invoices, customers, support tickets), define their intent first, decide which connected data source(s) below hold the data, and call `discover_data_sources`, `query_readonly_database`, or `query_readonly_api` to retrieve live facts before answering. Never invent numbers.',
    ...lines,
  ].join('\n');
}

/**
 * Native virtual tools automatically exposed to Chat LLM completions whenever enabled Data Sources exist.
 */
export function getNativeDataConnectorTools(): ToolDefinitionRecord[] {
  const enabled = listDataSources().filter((s) => s.enabled);
  if (enabled.length === 0) return [];
  const now = new Date().toISOString();

  return [
    {
      id: 'native_discover_data_sources',
      userId: 'system',
      name: 'discover_data_sources',
      description:
        'Analyze a business question, classify user intent, and find which connected read-only Databases or REST APIs contain the relevant tables or endpoints.',
      kind: 'builtin',
      webhookUrl: '',
      webhookMethod: 'POST',
      pythonCode: '',
      pythonEntrypoint: '',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'The user business question in Indonesian or English (e.g. "berapa revenue minggu ini")',
          },
        },
        required: ['question'],
      },
      enabled: true,
      createdAt: now,
    },
    {
      id: 'native_query_readonly_database',
      userId: 'system',
      name: 'query_readonly_database',
      description:
        'Execute a strictly READ-ONLY SELECT SQL query against a connected SQLite, PostgreSQL, or MySQL data source. All write/DDL operations are blocked.',
      kind: 'builtin',
      webhookUrl: '',
      webhookMethod: 'POST',
      pythonCode: '',
      pythonEntrypoint: '',
      parameters: {
        type: 'object',
        properties: {
          source_id: {
            type: 'string',
            description: 'ID of the connected database data source (e.g. ds_sample_sales_db)',
          },
          sql: {
            type: 'string',
            description: 'Read-only SELECT or WITH SQL query to run',
          },
        },
        required: ['source_id', 'sql'],
      },
      enabled: true,
      createdAt: now,
    },
    {
      id: 'native_query_readonly_api',
      userId: 'system',
      name: 'query_readonly_api',
      description:
        'Execute a strictly READ-ONLY HTTP GET request against a connected external or ERP REST API data source.',
      kind: 'builtin',
      webhookUrl: '',
      webhookMethod: 'GET',
      pythonCode: '',
      pythonEntrypoint: '',
      parameters: {
        type: 'object',
        properties: {
          source_id: {
            type: 'string',
            description: 'ID of the connected REST API data source (e.g. ds_sample_erp_api)',
          },
          endpoint_path: {
            type: 'string',
            description: 'Endpoint path to call (e.g. /revenue-summary)',
          },
          period: {
            type: 'string',
            description: 'Optional period parameter (today, this_week, last_week, this_month)',
          },
        },
        required: ['source_id', 'endpoint_path'],
      },
      enabled: true,
      createdAt: now,
    },
  ];
}
