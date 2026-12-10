import crypto from 'node:crypto';
import { getDataSourceById, listDataSources } from '../db/dataSourcesDb.ts';
import { classifyDataIntent, rankDataSourcesForIntent } from '../lib/dataIntentEngine.ts';
import { executePythonToolIsolated } from '../lib/pythonToolEngine.ts';
import {
  evaluateMathExpression,
  formatAndValidateJson,
  validateSafeExternalUrl,
} from '../lib/toolEngine.ts';
import type { ToolCallTrace, ToolDefinitionRecord } from '../types.ts';
import { executeReadOnlyApiOnSource, executeReadOnlySqlOnSource } from './dataSourceExecutor.ts';
import { generateGeminiEmbeddings } from './gemini.ts';
import { searchKnowledgeHybrid } from './pgVectorStore.ts';

export async function executeToolDefinition(params: {
  tool: ToolDefinitionRecord;
  args: Record<string, unknown>;
  userId: string;
  collectionIds?: string[];
}): Promise<ToolCallTrace> {
  const started = Date.now();
  const traceId = crypto.randomUUID().slice(0, 12);

  try {
    let result: unknown;

    if (params.tool.kind === 'python') {
      result = await executePythonToolIsolated({
        source: params.tool.pythonCode,
        entrypoint: params.tool.pythonEntrypoint || params.tool.name,
        args: params.args,
        valves: params.tool.valves || {},
      });
    } else if (params.tool.kind === 'builtin') {
      switch (params.tool.name) {
        case 'discover_data_sources': {
          const question = String(params.args.question ?? '').trim();
          const intent = classifyDataIntent(question);
          const catalog = listDataSources()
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
          const ranked = rankDataSourcesForIntent(intent, catalog);
          result = {
            intent,
            recommendedSources: ranked.map((r) => ({
              sourceId: r.source.id,
              name: r.source.name,
              kind: r.source.kind,
              readOnly: true,
              score: r.score,
              matchedSignals: r.matchedSignals,
              schemaSummary: r.source.schemaSummary,
              endpoints: r.source.endpoints,
            })),
          };
          break;
        }
        case 'query_readonly_database': {
          const sourceId = String(params.args.source_id ?? '').trim();
          const sql = String(params.args.sql ?? '').trim();
          const source = getDataSourceById(sourceId);
          if (!source || !source.enabled) {
            throw new Error(`Connected database source "${sourceId}" was not found or is disabled.`);
          }
          const out = await executeReadOnlySqlOnSource({
            source,
            rawSql: sql,
            actor: { userId: params.userId },
          });
          if (out.status !== 'ok') {
            throw new Error(out.error || 'Read-only SQL execution rejected.');
          }
          result = {
            sourceName: source.name,
            readOnly: true,
            executedSql: out.executedSql,
            rowCount: out.rowCount,
            rows: out.rows.slice(0, 50),
          };
          break;
        }
        case 'query_readonly_api': {
          const sourceId = String(params.args.source_id ?? '').trim();
          const endpointPath = String(params.args.endpoint_path ?? '').trim();
          const period = typeof params.args.period === 'string' ? params.args.period : '';
          const source = getDataSourceById(sourceId);
          if (!source || !source.enabled) {
            throw new Error(`Connected REST API source "${sourceId}" was not found or is disabled.`);
          }
          const out = await executeReadOnlyApiOnSource({
            source,
            endpointPath,
            queryParams: period ? { period } : {},
            actor: { userId: params.userId },
          });
          if (out.status !== 'ok') {
            throw new Error(out.error || 'Read-only REST API call failed.');
          }
          result = {
            sourceName: source.name,
            readOnly: true,
            endpointPath,
            data: out.data,
          };
          break;
        }
        case 'calculate_expression': {
          const expr = String(params.args.expression ?? '');
          const value = evaluateMathExpression(expr);
          result = { expression: expr, result: value };
          break;
        }
        case 'get_current_datetime': {
          const now = new Date();
          const tz =
            typeof params.args.timeZone === 'string' && params.args.timeZone.trim()
              ? params.args.timeZone.trim()
              : 'UTC';
          let formatted: string;
          try {
            formatted = new Intl.DateTimeFormat('en-US', {
              timeZone: tz,
              dateStyle: 'full',
              timeStyle: 'long',
            }).format(now);
          } catch {
            formatted = now.toUTCString();
          }
          result = {
            iso: now.toISOString(),
            unixSeconds: Math.floor(now.getTime() / 1000),
            timeZone: tz,
            formatted,
          };
          break;
        }
        case 'format_and_validate_json': {
          const raw = String(params.args.jsonString ?? '');
          result = formatAndValidateJson(raw);
          break;
        }
        case 'search_knowledge_base': {
          const query = String(params.args.query ?? '').trim();
          if (!query) throw new Error('Query is required');
          const topK = Math.min(8, Math.max(1, Number(params.args.topK) || 4));
          const [queryEmb] = await generateGeminiEmbeddings([query]);
          const hybrid = await searchKnowledgeHybrid({
            query,
            queryEmbedding: queryEmb,
            collectionIds: params.collectionIds,
            topK,
          });
          result = {
            query,
            vectorEngine: hybrid.vectorEngine,
            latencyMs: hybrid.latencyMs,
            matchCount: hybrid.matches.length,
            matches: hybrid.matches.map((h) => ({
              documentName: h.documentName,
              collectionName: h.collectionName,
              chunkIndex: h.chunkIndex + 1,
              score: h.score,
              excerpt: h.content.slice(0, 480),
            })),
          };
          break;
        }
        case 'fetch_public_webpage': {
          const rawUrl = String(params.args.url ?? '');
          const safeUrl = validateSafeExternalUrl(rawUrl, { requireHttps: true });
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 8000);
          try {
            const resp = await fetch(safeUrl.toString(), {
              headers: { 'User-Agent': 'Arahint-ToolRunner/1.0' },
              signal: controller.signal,
            });
            const text = await resp.text();
            const stripped = text
              .replace(/<script[\s\S]*?<\/script>/gi, ' ')
              .replace(/<style[\s\S]*?<\/style>/gi, ' ')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 2000);
            result = {
              url: safeUrl.toString(),
              status: resp.status,
              excerpt: stripped,
            };
          } finally {
            clearTimeout(timeout);
          }
          break;
        }
        default:
          throw new Error(`Unknown built-in tool: ${params.tool.name}`);
      }
    } else {
      // Custom Webhook tool with strict SSRF protection
      const safeUrl = validateSafeExternalUrl(params.tool.webhookUrl, { requireHttps: false });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const isGet = params.tool.webhookMethod === 'GET';
        if (isGet) {
          for (const [k, v] of Object.entries(params.args)) {
            safeUrl.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
          }
        }
        const resp = await fetch(safeUrl.toString(), {
          method: params.tool.webhookMethod,
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'OpenDeck-WebhookTool/1.0',
          },
          body: isGet ? undefined : JSON.stringify(params.args),
          signal: controller.signal,
        });
        const rawBody = await resp.text();
        let parsedBody: unknown = rawBody.slice(0, 2000);
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          // keep text
        }
        result = {
          status: resp.status,
          ok: resp.ok,
          data: parsedBody,
        };
      } finally {
        clearTimeout(timeout);
      }
    }

    return {
      id: traceId,
      name: params.tool.name,
      args: params.args,
      result,
      durationMs: Date.now() - started,
      status: 'success',
    };
  } catch (err) {
    return {
      id: traceId,
      name: params.tool.name,
      args: params.args,
      result: { error: err instanceof Error ? err.message : 'Tool execution failed' },
      durationMs: Date.now() - started,
      status: 'error',
    };
  }
}
