import { spawn } from 'node:child_process';
import type {
  WorkflowEdge,
  WorkflowEdgeHandle,
  WorkflowNode,
  WorkflowNodeRun,
} from '../types.ts';

export interface WorkflowExecutionContext {
  json: Record<string, unknown>;
  trigger: Record<string, unknown>;
  nodesByLabel: Record<string, Record<string, unknown>>;
  nodesById: Record<string, Record<string, unknown>>;
}

export interface WorkflowRuntimeAdapters {
  runAiAgent?: (input: {
    modelId: string;
    systemPrompt: string;
    prompt: string;
    temperature?: number;
    maxTokens?: number;
    reasoningEffort?: string;
    skillIds?: string[];
    collectionIds?: string[];
  }) => Promise<{ text: string; modelId: string; tokens?: number; reasoning?: string }>;
  runRagSearch?: (input: {
    query: string;
    collectionIds: string[];
    topK: number;
  }) => Promise<{ query: string; count: number; results: Array<Record<string, unknown>>; contextText: string }>;
  runPiiGuardrail?: (input: {
    text: string;
    direction: 'input' | 'output';
  }) => Promise<{
    originalText: string;
    maskedText: string;
    redactionCount: number;
    guardrailAllowed: boolean;
    blockMessage: string | null;
    hits: Array<Record<string, unknown>>;
  }>;
  runPythonCode?: (input: {
    code: string;
    data: Record<string, unknown>;
    trigger: Record<string, unknown>;
  }) => Promise<Record<string, unknown>>;
  runHttpRequest?: (input: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
  }) => Promise<{ status: number; ok: boolean; headers: Record<string, string>; data: unknown }>;
  runDataSourceQuery?: (input: {
    mode: 'smart_intent' | 'source_query';
    question?: string;
    sourceId?: string;
    query?: string;
    endpointPath?: string;
  }) => Promise<Record<string, unknown>>;
}

/**
 * Resolve dotted paths like "user.profile.email" or "items.0.name" safely.
 */
export function getByPath(obj: unknown, dottedPath: string): unknown {
  if (!dottedPath) return obj;
  const parts = dottedPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * Evaluate a single n8n-style expression inside {{ ... }}.
 * Supports:
 * - $json.field / $input.item.json.field
 * - $trigger.field
 * - $node["Node Label"].json.field
 * - $now
 */
export function evaluateExpression(rawExpr: string, ctx: WorkflowExecutionContext): unknown {
  const expr = rawExpr.trim();
  if (!expr) return '';
  if (expr === '$now') return new Date().toISOString();
  if (expr === '$json' || expr === '$input.item.json') return ctx.json;
  if (expr === '$trigger') return ctx.trigger;

  if (expr.startsWith('$json.')) {
    return getByPath(ctx.json, expr.slice('$json.'.length));
  }
  if (expr.startsWith('$input.item.json.')) {
    return getByPath(ctx.json, expr.slice('$input.item.json.'.length));
  }
  if (expr.startsWith('$trigger.')) {
    return getByPath(ctx.trigger, expr.slice('$trigger.'.length));
  }

  const nodeMatch = /^\$node\[(?:"([^"]+)"|'([^']+)')\]\.json(?:\.(.*))?$/.exec(expr);
  if (nodeMatch) {
    const labelOrId = nodeMatch[1] || nodeMatch[2];
    const subpath = nodeMatch[3] || '';
    const sourceObj = ctx.nodesByLabel[labelOrId] ?? ctx.nodesById[labelOrId];
    return subpath ? getByPath(sourceObj, subpath) : sourceObj;
  }

  // Fallback: try direct lookup on current json
  const direct = getByPath(ctx.json, expr);
  return direct !== undefined ? direct : '';
}

/**
 * Interpolate n8n-style {{ expression }} tokens inside strings or nested JSON structures.
 */
export function resolveTemplates(value: unknown, ctx: WorkflowExecutionContext): unknown {
  if (typeof value === 'string') {
    const exactMatch = /^\s*\{\{\s*([^}]+)\s*\}\}\s*$/.exec(value);
    if (exactMatch) {
      const resolved = evaluateExpression(exactMatch[1], ctx);
      return resolved !== undefined ? resolved : '';
    }
    return value.replace(/\{\{\s*([^}]+)\s*\}\}/g, (_full, inner: string) => {
      const resolved = evaluateExpression(inner, ctx);
      if (resolved === undefined || resolved === null) return '';
      if (typeof resolved === 'object') return JSON.stringify(resolved);
      return String(resolved);
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplates(item, ctx));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveTemplates(v, ctx);
    }
    return out;
  }
  return value;
}

/**
 * Evaluate n8n IF condition operators deterministically.
 */
export function evaluateCondition(
  leftRaw: unknown,
  operator: string,
  rightRaw: unknown
): boolean {
  const leftStr = leftRaw === undefined || leftRaw === null ? '' : String(leftRaw);
  const rightStr = rightRaw === undefined || rightRaw === null ? '' : String(rightRaw);

  switch (operator) {
    case 'equals':
      return leftStr.toLowerCase() === rightStr.toLowerCase();
    case 'not_equals':
      return leftStr.toLowerCase() !== rightStr.toLowerCase();
    case 'contains':
      return leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'not_contains':
      return !leftStr.toLowerCase().includes(rightStr.toLowerCase());
    case 'greater_than':
      return Number(leftRaw) > Number(rightRaw);
    case 'less_than':
      return Number(leftRaw) < Number(rightRaw);
    case 'exists':
      return leftRaw !== undefined && leftRaw !== null && leftStr.trim() !== '';
    case 'is_empty':
      return leftRaw === undefined || leftRaw === null || leftStr.trim() === '';
    case 'is_true':
      return leftRaw === true || leftStr.toLowerCase() === 'true' || leftStr === '1';
    case 'is_false':
      return leftRaw === false || leftStr.toLowerCase() === 'false' || leftStr === '0' || leftStr === '';
    case 'regex':
      try {
        return new RegExp(rightStr, 'i').test(leftStr);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

/**
 * Deterministic Kahn topological sort with cycle detection.
 */
export function topologicalSortNodes(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;
    if (edge.source === edge.target) {
      throw new Error(`Workflow cycle detected: node "${edge.source}" connects to itself.`);
    }
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) || 0) + 1);
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) || 0) === 0) {
      queue.push(node.id);
    }
  }

  const sorted: WorkflowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) sorted.push(node);
    for (const next of adjacency.get(id) || []) {
      const deg = (inDegree.get(next) || 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  if (sorted.length !== nodes.length) {
    throw new Error('Workflow contains a cycle. Remove circular connections before running.');
  }
  return sorted;
}

/**
 * Isolated host Python 3 code node runner (`python3 -I`, stripped env, safe stdlib).
 */
export function runIsolatedWorkflowPython(input: {
  code: string;
  data: Record<string, unknown>;
  trigger: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<Record<string, unknown>> {
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 8000, 500), 15000);
  const runnerScript = `
import builtins, json, math, re, statistics, datetime, sys, hashlib, base64

ALLOWED_MODULES = {
    "json", "math", "re", "statistics", "datetime", "collections",
    "itertools", "functools", "decimal", "fractions", "hashlib",
    "base64", "string", "textwrap", "urllib.parse", "uuid", "random"
}

_orig_import = builtins.__import__
def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    root = name.split(".")[0]
    if name in ALLOWED_MODULES or root in ALLOWED_MODULES:
        return _orig_import(name, globals, locals, fromlist, level)
    raise ImportError(f"Module '{name}' is blocked inside Arahint workflow Python sandbox.")

SAFE_BUILTINS = {k: getattr(builtins, k) for k in [
    "abs", "all", "any", "bool", "dict", "enumerate", "filter", "float",
    "format", "frozenset", "int", "isinstance", "len", "list", "map",
    "max", "min", "pow", "range", "repr", "reversed", "round", "set",
    "slice", "sorted", "str", "sum", "tuple", "type", "zip",
    "Exception", "ValueError", "TypeError", "KeyError", "IndexError"
]}
SAFE_BUILTINS["__import__"] = _safe_import

payload = json.loads(sys.stdin.read() or "{}")
code = payload.get("code", "")
data = payload.get("data", {})
trigger = payload.get("trigger", {})

ns = {
    "__builtins__": SAFE_BUILTINS,
    "__name__": "__arahint_workflow__",
    "data": data,
    "item": data,
    "trigger": trigger,
    "result": None,
}
exec(compile(code, "<workflow_python_node>", "exec"), ns, ns)

if callable(ns.get("run")):
    out = ns["run"](data, trigger)
elif ns.get("result") is not None:
    out = ns["result"]
else:
    out = ns.get("data", data)

if not isinstance(out, dict):
    out = {"result": out}

print(json.dumps({"ok": True, "output": out}, default=str))
`;

  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', runnerScript], {
      env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONIOENCODING: 'utf-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`Python Code node timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error(`Unable to execute python3: ${err.message}`));
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        reject(new Error((stderr || stdout || `Python exited with code ${code}`).trim()));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as { ok: boolean; output: Record<string, unknown> };
        resolve(parsed.output ?? {});
      } catch {
        reject(new Error(`Invalid JSON returned by Python Code node: ${stdout.slice(0, 200)}`));
      }
    });

    child.stdin.write(
      JSON.stringify({ code: input.code, data: input.data, trigger: input.trigger })
    );
    child.stdin.end();
  });
}

function isBlockedPrivateUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return true;
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === '0.0.0.0' ||
      host.startsWith('169.254.')
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Execute an entire n8n-style DAG workflow with branching, expression interpolation,
 * per-node timing, and real host adapters.
 */
export async function executeWorkflowGraph(params: {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  triggerInput: Record<string, unknown>;
  adapters: WorkflowRuntimeAdapters;
}): Promise<{
  status: 'success' | 'error';
  output: Record<string, unknown>;
  nodeRuns: WorkflowNodeRun[];
  errorMessage: string | null;
  durationMs: number;
}> {
  const startedAt = Date.now();
  const orderedNodes = topologicalSortNodes(params.nodes, params.edges);

  const incomingEdges = new Map<string, WorkflowEdge[]>();
  for (const n of params.nodes) incomingEdges.set(n.id, []);
  for (const e of params.edges) {
    if (incomingEdges.has(e.target)) {
      incomingEdges.get(e.target)!.push(e);
    }
  }

  // Track which outgoing handles were activated by each executed node
  const activatedHandles = new Map<string, Set<WorkflowEdgeHandle>>();
  const nodeOutputs = new Map<string, Record<string, unknown>>();
  const nodesByLabel: Record<string, Record<string, unknown>> = {};
  const nodesById: Record<string, Record<string, unknown>> = {};
  const nodeRuns: WorkflowNodeRun[] = [];

  let finalOutput: Record<string, unknown> = params.triggerInput;
  let explicitRespondOutput: Record<string, unknown> | null = null;
  let workflowError: string | null = null;

  for (const node of orderedNodes) {
    const inEdges = incomingEdges.get(node.id) || [];
    const isTriggerNode =
      node.type === 'manual_trigger' ||
      node.type === 'webhook_trigger' ||
      node.type === 'schedule_trigger' ||
      node.type === 'chat_event_trigger';

    // Determine if this node should execute based on active upstream handles
    let activeUpstreamEdges: WorkflowEdge[] = [];
    if (inEdges.length > 0) {
      activeUpstreamEdges = inEdges.filter((e) => {
        const handles = activatedHandles.get(e.source);
        return handles ? handles.has(e.sourceHandle || 'main') : false;
      });
      if (activeUpstreamEdges.length === 0) {
        nodeRuns.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeType: node.type,
          status: 'skipped',
          durationMs: 0,
          input: {},
          output: {},
        });
        continue;
      }
    } else if (!isTriggerNode && orderedNodes.some((n) => n.type.endsWith('_trigger')) && nodeRuns.length > 0) {
      // Disconnected non-trigger node: still run with trigger input if enabled, unless disabled
    }

    if (node.disabled) {
      nodeRuns.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'skipped',
        durationMs: 0,
        input: {},
        output: {},
      });
      continue;
    }

    // Build merged input JSON from active upstream nodes (or trigger payload)
    let inputJson: Record<string, unknown> = {};
    if (activeUpstreamEdges.length === 0) {
      inputJson = { ...params.triggerInput };
    } else if (activeUpstreamEdges.length === 1) {
      inputJson = { ...(nodeOutputs.get(activeUpstreamEdges[0].source) || {}) };
    } else {
      for (const e of activeUpstreamEdges) {
        Object.assign(inputJson, nodeOutputs.get(e.source) || {});
      }
    }

    const ctx: WorkflowExecutionContext = {
      json: inputJson,
      trigger: params.triggerInput,
      nodesByLabel,
      nodesById,
    };

    const nodeStart = Date.now();
    try {
      let outJson: Record<string, unknown> = { ...inputJson };
      let activeOutHandles: WorkflowEdgeHandle[] = ['main'];
      let chosenBranch: string | undefined;

      switch (node.type) {
        case 'manual_trigger':
        case 'webhook_trigger':
        case 'schedule_trigger':
        case 'chat_event_trigger': {
          const defaultPayload =
            node.config.samplePayload && typeof node.config.samplePayload === 'object'
              ? (node.config.samplePayload as Record<string, unknown>)
              : {};
          outJson = {
            ...defaultPayload,
            ...params.triggerInput,
            _trigger: {
              type: node.type,
              firedAt: new Date().toISOString(),
            },
          };
          break;
        }

        case 'set_fields': {
          const keepExisting = node.config.keepExisting !== false;
          const rawFields = node.config.fields;
          let parsedFields: Record<string, unknown> = {};
          if (typeof rawFields === 'string') {
            parsedFields = JSON.parse(rawFields || '{}') as Record<string, unknown>;
          } else if (rawFields && typeof rawFields === 'object') {
            parsedFields = rawFields as Record<string, unknown>;
          }
          const resolvedFields = resolveTemplates(parsedFields, ctx) as Record<string, unknown>;
          outJson = keepExisting ? { ...inputJson, ...resolvedFields } : { ...resolvedFields };
          break;
        }

        case 'if_condition': {
          const leftExpr = String(node.config.leftValue || '{{$json.priority}}');
          const operator = String(node.config.operator || 'equals');
          const rightExpr = String(node.config.rightValue ?? '');
          const leftVal = resolveTemplates(leftExpr, ctx);
          const rightVal = resolveTemplates(rightExpr, ctx);
          const matched = evaluateCondition(leftVal, operator, rightVal);
          chosenBranch = matched ? 'true' : 'false';
          activeOutHandles = [matched ? 'true' : 'false'];
          outJson = {
            ...inputJson,
            _condition: {
              matched,
              branch: chosenBranch,
              leftValue: leftVal,
              operator,
              rightValue: rightVal,
            },
          };
          break;
        }

        case 'switch_router': {
          const expr = String(node.config.fieldExpression || '{{$json.category}}');
          const resolvedVal = String(resolveTemplates(expr, ctx) ?? '').toLowerCase();
          const case0 = String(node.config.case0Value || '').toLowerCase();
          const case1 = String(node.config.case1Value || '').toLowerCase();
          let handle: WorkflowEdgeHandle = 'fallback';
          if (case0 && resolvedVal === case0) handle = 'branch_0';
          else if (case1 && resolvedVal === case1) handle = 'branch_1';
          chosenBranch = handle;
          activeOutHandles = [handle];
          outJson = {
            ...inputJson,
            _switch: { value: resolvedVal, branch: handle },
          };
          break;
        }

        case 'merge_delay': {
          const delayMs = Math.min(Math.max(Number(node.config.delayMs || 0), 0), 3000);
          if (delayMs > 0) {
            await new Promise((r) => setTimeout(r, delayMs));
          }
          outJson = { ...inputJson, _mergedAt: new Date().toISOString() };
          break;
        }

        case 'pii_guardrail': {
          if (!params.adapters.runPiiGuardrail) {
            throw new Error('PII & Guardrail adapter is not configured.');
          }
          const textTemplate = String(
            node.config.textExpression || '{{$json.message}}'
          );
          const textValue = String(resolveTemplates(textTemplate, ctx) ?? '');
          const direction = node.config.direction === 'output' ? 'output' : 'input';
          const res = await params.adapters.runPiiGuardrail({ text: textValue, direction });
          const blockOnViolation = node.config.blockOnViolation === true;
          if (blockOnViolation && !res.guardrailAllowed) {
            throw new Error(res.blockMessage || 'Blocked by Arahint AI Guardrail policy.');
          }
          outJson = {
            ...inputJson,
            maskedText: res.maskedText,
            redactionCount: res.redactionCount,
            guardrailAllowed: res.guardrailAllowed,
            guardrailBlockMessage: res.blockMessage,
            guardrailHits: res.hits,
          };
          break;
        }

        case 'rag_search': {
          if (!params.adapters.runRagSearch) {
            throw new Error('RAG Search adapter is not configured.');
          }
          const queryTemplate = String(node.config.queryExpression || '{{$json.query}}');
          const query = String(resolveTemplates(queryTemplate, ctx) ?? '').trim();
          const collectionIds = Array.isArray(node.config.collectionIds)
            ? (node.config.collectionIds as string[])
            : [];
          const topK = Math.min(Math.max(Number(node.config.topK || 4), 1), 10);
          const ragRes = await params.adapters.runRagSearch({ query, collectionIds, topK });
          outJson = {
            ...inputJson,
            ragQuery: ragRes.query,
            ragCount: ragRes.count,
            ragResults: ragRes.results,
            ragContext: ragRes.contextText,
          };
          break;
        }

        case 'ai_agent': {
          if (!params.adapters.runAiAgent) {
            throw new Error('AI Agent adapter is not configured.');
          }
          const modelId = String(node.config.modelId || 'pipe:host-python-pipe');
          const systemPrompt = String(
            resolveTemplates(String(node.config.systemPrompt || ''), ctx) ?? ''
          );
          const prompt = String(
            resolveTemplates(
              String(node.config.promptTemplate || '{{$json.message}}'),
              ctx
            ) ?? ''
          );
          const aiRes = await params.adapters.runAiAgent({
            modelId,
            systemPrompt,
            prompt,
            temperature:
              node.config.temperature !== undefined && node.config.temperature !== ''
                ? Number(node.config.temperature)
                : undefined,
            maxTokens:
              node.config.maxTokens !== undefined && node.config.maxTokens !== ''
                ? Number(node.config.maxTokens)
                : undefined,
            reasoningEffort: node.config.reasoningEffort
              ? String(node.config.reasoningEffort)
              : undefined,
            skillIds: Array.isArray(node.config.skillIds)
              ? (node.config.skillIds as string[])
              : [],
            collectionIds: Array.isArray(node.config.collectionIds)
              ? (node.config.collectionIds as string[])
              : [],
          });
          outJson = {
            ...inputJson,
            aiText: aiRes.text,
            aiModel: aiRes.modelId,
            aiTokens: aiRes.tokens ?? 0,
            ...(aiRes.reasoning ? { aiReasoning: aiRes.reasoning } : {}),
          };
          break;
        }

        case 'ai_classifier': {
          const textTemplate = String(node.config.textExpression || '{{$json.message}}');
          const text = String(resolveTemplates(textTemplate, ctx) ?? '');
          const categoriesRaw = String(node.config.categories || 'urgent, billing, technical, general');
          const categories = categoriesRaw
            .split(',')
            .map((c) => c.trim().toLowerCase())
            .filter(Boolean);
          const lower = text.toLowerCase();
          let matchedCategory = categories[categories.length - 1] || 'general';
          for (const cat of categories) {
            if (lower.includes(cat)) {
              matchedCategory = cat;
              break;
            }
          }
          if (
            matchedCategory === (categories[categories.length - 1] || 'general') &&
            /\b(outage|down|urgent|critical|breach|p0|emergency|asap)\b/i.test(text) &&
            categories.includes('urgent')
          ) {
            matchedCategory = 'urgent';
          }
          outJson = {
            ...inputJson,
            classification: matchedCategory,
            classifiedText: text,
            confidence: matchedCategory !== 'general' ? 0.92 : 0.75,
          };
          break;
        }

        case 'python_code': {
          const code = String(node.config.pythonCode || 'result = data');
          const runner = params.adapters.runPythonCode || runIsolatedWorkflowPython;
          const pyOut = await runner({ code, data: inputJson, trigger: params.triggerInput });
          outJson = { ...inputJson, ...pyOut };
          break;
        }

        case 'http_request': {
          const method = String(node.config.method || 'GET').toUpperCase();
          const url = String(resolveTemplates(String(node.config.url || ''), ctx) ?? '').trim();
          if (!url || isBlockedPrivateUrl(url)) {
            throw new Error('HTTP Request requires a valid http(s) URL (cloud metadata hosts blocked).');
          }
          let headers: Record<string, string> = {};
          if (typeof node.config.headersJson === 'string' && node.config.headersJson.trim()) {
            headers = resolveTemplates(JSON.parse(node.config.headersJson), ctx) as Record<string, string>;
          }
          let body: unknown = undefined;
          if (method !== 'GET' && method !== 'HEAD' && typeof node.config.bodyJson === 'string' && node.config.bodyJson.trim()) {
            body = resolveTemplates(JSON.parse(node.config.bodyJson), ctx);
          }
          if (params.adapters.runHttpRequest) {
            const httpRes = await params.adapters.runHttpRequest({ method, url, headers, body });
            outJson = { ...inputJson, httpStatus: httpRes.status, httpOk: httpRes.ok, httpData: httpRes.data };
          } else {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 10000);
            try {
              const res = await fetch(url, {
                method,
                headers: {
                  'User-Agent': 'Arahint-WorkflowRunner/1.0',
                  ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                  ...headers,
                },
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal: controller.signal,
              });
              const rawText = await res.text();
              let parsedData: unknown = rawText;
              try {
                parsedData = JSON.parse(rawText);
              } catch {
                // Keep plain text
              }
              outJson = {
                ...inputJson,
                httpStatus: res.status,
                httpOk: res.ok,
                httpData: parsedData,
              };
            } finally {
              clearTimeout(timer);
            }
          }
          break;
        }

        case 'data_source_query': {
          if (!params.adapters.runDataSourceQuery) {
            throw new Error('Data Source Query adapter is not configured.');
          }
          const mode = node.config.mode === 'source_query' ? 'source_query' : 'smart_intent';
          const question = String(
            resolveTemplates(String(node.config.question || '{{$json.question}}'), ctx) ?? ''
          ).trim();
          const sourceId = String(node.config.sourceId || '').trim();
          const query = String(resolveTemplates(String(node.config.query || ''), ctx) ?? '').trim();
          const endpointPath = String(
            resolveTemplates(String(node.config.endpointPath || ''), ctx) ?? ''
          ).trim();
          const dsRes = await params.adapters.runDataSourceQuery({
            mode,
            question,
            sourceId,
            query,
            endpointPath,
          });
          outJson = { ...inputJson, ...dsRes };
          break;
        }

        case 'telegram_send': {
          const botToken = String(resolveTemplates(String(node.config.botToken || ''), ctx) ?? '').trim();
          const chatId = String(resolveTemplates(String(node.config.chatId || ''), ctx) ?? '').trim();
          const messageThreadId = String(node.config.messageThreadId || '').trim();
          const text = String(resolveTemplates(String(node.config.messageTemplate || '{{$json.message}}'), ctx) ?? '');
          const photoUrl = String(resolveTemplates(String(node.config.photoUrl || ''), ctx) ?? '').trim();
          const parseMode = String(node.config.parseMode || 'Markdown');
          const buttonText = String(node.config.buttonText || '').trim();
          const buttonUrl = String(resolveTemplates(String(node.config.buttonUrl || ''), ctx) ?? '').trim();
          const dryRun = node.config.dryRun === true || !botToken || !chatId;

          const replyMarkup =
            buttonText && buttonUrl && /^https?:\/\//i.test(buttonUrl)
              ? { inline_keyboard: [[{ text: buttonText, url: buttonUrl }]] }
              : undefined;

          const isPhoto = Boolean(photoUrl && /^https?:\/\//i.test(photoUrl));
          const apiMethod = isPhoto ? 'sendPhoto' : 'sendMessage';
          const payload: Record<string, unknown> = {
            chat_id: chatId || '@preview_group',
            ...(messageThreadId ? { message_thread_id: Number(messageThreadId) } : {}),
            parse_mode: parseMode,
            ...(isPhoto ? { photo: photoUrl, caption: text.slice(0, 1024) } : { text: text.slice(0, 4096) }),
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          };

          if (dryRun) {
            outJson = {
              ...inputJson,
              telegramDelivered: false,
              telegramDryRun: true,
              telegramMethod: apiMethod,
              telegramPayload: payload,
              telegramNote:
                'Dry-run preview (provide Bot Token & Group/Chat ID such as -100... to dispatch live via Telegram Bot API).',
            };
          } else {
            const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/${apiMethod}`;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 10000);
            try {
              const resp = await fetch(tgUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller.signal,
              });
              const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
              if (!resp.ok || data.ok === false) {
                throw new Error(`Telegram API error (${resp.status}): ${String(data.description || 'Unknown error')}`);
              }
              outJson = {
                ...inputJson,
                telegramDelivered: true,
                telegramDryRun: false,
                telegramMethod: apiMethod,
                telegramResponse: data,
              };
            } finally {
              clearTimeout(timer);
            }
          }
          break;
        }

        case 'slack_notify': {
          const webhookUrl = String(resolveTemplates(String(node.config.webhookUrl || ''), ctx) ?? '').trim();
          const channel = String(node.config.channel || '#ops-alerts').trim();
          const message = String(
            resolveTemplates(String(node.config.messageTemplate || '{{$json.message}}'), ctx) ?? ''
          );
          const dryRun = node.config.dryRun === true || !webhookUrl;
          const payload = { channel, text: message };

          if (dryRun) {
            outJson = {
              ...inputJson,
              slackDelivered: false,
              slackDryRun: true,
              slackPayload: payload,
              slackNote: 'Dry-run preview (set a valid https://hooks.slack.com/... webhook URL to post live).',
            };
          } else {
            const parsed = new URL(webhookUrl);
            if (parsed.protocol !== 'https:' || !['hooks.slack.com', 'slack.com'].includes(parsed.hostname)) {
              throw new Error('Slack node only permits https://hooks.slack.com or https://slack.com URLs.');
            }
            const resp = await fetch(parsed.toString(), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            outJson = {
              ...inputJson,
              slackDelivered: resp.ok,
              slackDryRun: false,
              slackStatus: resp.status,
            };
          }
          break;
        }

        case 'discord_webhook': {
          const webhookUrl = String(resolveTemplates(String(node.config.webhookUrl || ''), ctx) ?? '').trim();
          const username = String(node.config.username || 'Arahint Intelligence');
          const title = String(resolveTemplates(String(node.config.embedTitle || 'Arahint Alert'), ctx) ?? '');
          const message = String(
            resolveTemplates(String(node.config.messageTemplate || '{{$json.message}}'), ctx) ?? ''
          );
          const dryRun = node.config.dryRun === true || !webhookUrl;
          const payload = {
            username,
            embeds: [{ title, description: message.slice(0, 4000), color: 2563_947 }],
          };

          if (dryRun) {
            outJson = {
              ...inputJson,
              discordDelivered: false,
              discordDryRun: true,
              discordPayload: payload,
              discordNote: 'Dry-run preview (set https://discord.com/api/webhooks/... to post live).',
            };
          } else {
            const parsed = new URL(webhookUrl);
            if (
              parsed.protocol !== 'https:' ||
              !['discord.com', 'discordapp.com'].includes(parsed.hostname) ||
              !parsed.pathname.startsWith('/api/webhooks/')
            ) {
              throw new Error('Discord node only permits https://discord.com/api/webhooks/... URLs.');
            }
            const resp = await fetch(parsed.toString(), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            outJson = {
              ...inputJson,
              discordDelivered: resp.ok,
              discordDryRun: false,
              discordStatus: resp.status,
            };
          }
          break;
        }

        case 's3_storage': {
          if (!params.adapters.runDataSourceQuery) {
            throw new Error('S3 Storage adapter is not configured.');
          }
          const sourceId = String(node.config.sourceId || '').trim();
          const prefixOrKey = String(
            resolveTemplates(String(node.config.prefixOrKey || ''), ctx) ?? ''
          ).trim();
          const res = await params.adapters.runDataSourceQuery({
            mode: 'source_query',
            sourceId,
            endpointPath: prefixOrKey,
          });
          outJson = { ...inputJson, ...res };
          break;
        }

        case 'github_jira_issue': {
          const provider = String(node.config.provider || 'github');
          const endpointUrl = String(resolveTemplates(String(node.config.endpointUrl || ''), ctx) ?? '').trim();
          const authHeader = String(node.config.authToken || '').trim();
          const title = String(resolveTemplates(String(node.config.issueTitle || '{{$json.headline}}'), ctx) ?? '');
          const body = String(resolveTemplates(String(node.config.issueBody || '{{$json.message}}'), ctx) ?? '');
          const dryRun = node.config.dryRun === true || !endpointUrl || !authHeader;

          const payload =
            provider === 'jira'
              ? { fields: { summary: title, description: body } }
              : { title, body };

          if (dryRun) {
            outJson = {
              ...inputJson,
              trackerDelivered: false,
              trackerDryRun: true,
              trackerProvider: provider,
              trackerPayload: payload,
              trackerNote: 'Dry-run preview (configure API URL and PAT/Bearer token to submit live).',
            };
          } else {
            if (isBlockedPrivateUrl(endpointUrl)) {
              throw new Error('Invalid issue tracker API URL.');
            }
            const resp = await fetch(endpointUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Authorization: authHeader.startsWith('Bearer ') || authHeader.startsWith('Basic ')
                  ? authHeader
                  : `Bearer ${authHeader}`,
              },
              body: JSON.stringify(payload),
            });
            const data = await resp.json().catch(() => ({}));
            outJson = {
              ...inputJson,
              trackerDelivered: resp.ok,
              trackerDryRun: false,
              trackerStatus: resp.status,
              trackerResponse: data,
            };
          }
          break;
        }

        case 'respond_output': {
          const statusCode = Number(node.config.statusCode || 200);
          let responseObj: Record<string, unknown> = { ...inputJson };
          if (typeof node.config.responseJson === 'string' && node.config.responseJson.trim()) {
            const parsed = JSON.parse(node.config.responseJson);
            responseObj = resolveTemplates(parsed, ctx) as Record<string, unknown>;
          }
          outJson = { statusCode, ...responseObj };
          explicitRespondOutput = outJson;
          break;
        }
      }

      nodeOutputs.set(node.id, outJson);
      nodesByLabel[node.label] = outJson;
      nodesById[node.id] = outJson;
      activatedHandles.set(node.id, new Set(activeOutHandles));
      finalOutput = outJson;

      nodeRuns.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'success',
        durationMs: Date.now() - nodeStart,
        branch: chosenBranch,
        input: inputJson,
        output: outJson,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Node execution failed.';
      nodeRuns.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        status: 'error',
        durationMs: Date.now() - nodeStart,
        input: inputJson,
        output: {},
        error: msg,
      });

      if (node.config.continueOnFail === true) {
        const errOut = { ...inputJson, _error: msg };
        nodeOutputs.set(node.id, errOut);
        nodesByLabel[node.label] = errOut;
        nodesById[node.id] = errOut;
        activatedHandles.set(node.id, new Set(['main']));
        continue;
      }

      workflowError = `Node "${node.label}" failed: ${msg}`;
      return {
        status: 'error',
        output: { error: workflowError },
        nodeRuns,
        errorMessage: workflowError,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  return {
    status: 'success',
    output: explicitRespondOutput ?? finalOutput,
    nodeRuns,
    errorMessage: null,
    durationMs: Date.now() - startedAt,
  };
}
