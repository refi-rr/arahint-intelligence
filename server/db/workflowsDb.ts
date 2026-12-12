import crypto from 'node:crypto';
import { getDb } from './database.ts';
import type {
  WorkflowEdge,
  WorkflowExecutionRecord,
  WorkflowExecutionSummary,
  WorkflowNode,
  WorkflowNodeRun,
  WorkflowRecord,
  WorkflowSummary,
} from '../types.ts';

export interface WorkflowTemplateDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  scheduleMinutes: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export const WORKFLOW_TEMPLATES: WorkflowTemplateDefinition[] = [
  {
    id: 'tpl-pii-support-triage',
    name: 'PII-Safe Support Triage & Escalation',
    category: 'Governance & Ops',
    description:
      'Receives incoming ticket via Webhook, masks PII & checks Guardrails, classifies urgency, branches via IF condition, enriches with host Python 3, and returns structured JSON.',
    scheduleMinutes: 0,
    nodes: [
      {
        id: 'node_trigger',
        type: 'webhook_trigger',
        label: 'Incoming Ticket Webhook',
        position: { x: 40, y: 160 },
        config: {
          samplePayload: {
            customer: 'Rina Wijaya',
            email: 'rina.wijaya@corp.co.id',
            nik: '3273011508920004',
            message:
              'URGENT production outage reported by rina.wijaya@corp.co.id (NIK 3273011508920004). API gateway latency spiked.',
          },
        },
      },
      {
        id: 'node_pii',
        type: 'pii_guardrail',
        label: 'PII Mask & Guardrail',
        position: { x: 310, y: 160 },
        config: {
          textExpression: '{{$json.message}}',
          direction: 'input',
          blockOnViolation: false,
        },
      },
      {
        id: 'node_classify',
        type: 'ai_classifier',
        label: 'Urgency Classifier',
        position: { x: 580, y: 160 },
        config: {
          textExpression: '{{$json.maskedText}}',
          categories: 'urgent, billing, technical, general',
        },
      },
      {
        id: 'node_if',
        type: 'if_condition',
        label: 'Is Urgent?',
        position: { x: 850, y: 160 },
        config: {
          leftValue: '{{$json.classification}}',
          operator: 'equals',
          rightValue: 'urgent',
        },
      },
      {
        id: 'node_py_urgent',
        type: 'python_code',
        label: 'Python P0 Escalation',
        position: { x: 1130, y: 60 },
        config: {
          pythonCode: `import hashlib
masked = str(data.get("maskedText", ""))
digest = hashlib.sha256(masked.encode()).hexdigest()[:8].upper()
result = {
    "route": "P0_INCIDENT_COMMAND",
    "sla_minutes": 15,
    "ticket_ref": f"ARH-{digest}",
    "summary": masked[:160],
}`,
        },
      },
      {
        id: 'node_std_queue',
        type: 'set_fields',
        label: 'Standard Support Queue',
        position: { x: 1130, y: 265 },
        config: {
          keepExisting: true,
          fields: {
            route: 'STANDARD_QUEUE',
            sla_minutes: 240,
            ticket_ref: 'ARH-STD',
          },
        },
      },
      {
        id: 'node_respond',
        type: 'respond_output',
        label: 'Respond JSON',
        position: { x: 1410, y: 160 },
        config: {
          statusCode: 200,
          responseJson:
            '{"ok": true, "route": "{{$json.route}}", "ticketRef": "{{$json.ticket_ref}}", "slaMinutes": "{{$json.sla_minutes}}", "piiRedacted": "{{$json.redactionCount}}", "cleanMessage": "{{$json.maskedText}}"}',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'node_trigger', sourceHandle: 'main', target: 'node_pii' },
      { id: 'e2', source: 'node_pii', sourceHandle: 'main', target: 'node_classify' },
      { id: 'e3', source: 'node_classify', sourceHandle: 'main', target: 'node_if' },
      { id: 'e4', source: 'node_if', sourceHandle: 'true', target: 'node_py_urgent' },
      { id: 'e5', source: 'node_if', sourceHandle: 'false', target: 'node_std_queue' },
      { id: 'e6', source: 'node_py_urgent', sourceHandle: 'main', target: 'node_respond' },
      { id: 'e7', source: 'node_std_queue', sourceHandle: 'main', target: 'node_respond' },
    ],
  },
  {
    id: 'tpl-rag-brief-automation',
    name: 'Scheduled RAG Knowledge Brief',
    category: 'RAG & Intelligence',
    description:
      'Runs on a schedule or manually: retrieves top Knowledge Base chunks via hybrid RAG, formats an executive brief in Python 3, and outputs citations.',
    scheduleMinutes: 60,
    nodes: [
      {
        id: 'n_sched',
        type: 'schedule_trigger',
        label: 'Hourly Schedule Trigger',
        position: { x: 40, y: 140 },
        config: {
          intervalMinutes: 60,
          samplePayload: {
            query: 'Admin-controlled model ACLs, Python tools, and OpenAPI tenant provisioning',
          },
        },
      },
      {
        id: 'n_rag',
        type: 'rag_search',
        label: 'Knowledge Base Search',
        position: { x: 330, y: 140 },
        config: {
          queryExpression: '{{$json.query}}',
          collectionIds: [],
          topK: 3,
        },
      },
      {
        id: 'n_py_digest',
        type: 'python_code',
        label: 'Executive Digest Builder',
        position: { x: 630, y: 140 },
        config: {
          pythonCode: `hits = data.get("ragResults", [])
sources = [f"{h.get('documentName', 'doc')} (score {h.get('score', 0)})" for h in hits]
result = {
    "headline": f"Arahint Knowledge Brief ({len(hits)} grounded sources)",
    "sources": sources,
    "excerpt": (hits[0].get("content", "")[:220] if hits else "No matching chunks."),
}`,
        },
      },
      {
        id: 'n_out',
        type: 'respond_output',
        label: 'Publish Brief Output',
        position: { x: 930, y: 140 },
        config: {
          statusCode: 200,
          responseJson:
            '{"headline": "{{$json.headline}}", "sourceCount": "{{$json.ragCount}}", "sources": "{{$json.sources}}", "excerpt": "{{$json.excerpt}}"}',
        },
      },
    ],
    edges: [
      { id: 'er1', source: 'n_sched', sourceHandle: 'main', target: 'n_rag' },
      { id: 'er2', source: 'n_rag', sourceHandle: 'main', target: 'n_py_digest' },
      { id: 'er3', source: 'n_py_digest', sourceHandle: 'main', target: 'n_out' },
    ],
  },
  {
    id: 'tpl-ai-agent-audit',
    name: 'AI Agent Governance Pipeline',
    category: 'AI Agents',
    description:
      'Sanitizes input PII, invokes an Arahint AI model or Python Pipe with custom parameters & Skills, then formats the final audited reply.',
    scheduleMinutes: 0,
    nodes: [
      {
        id: 'a_trig',
        type: 'manual_trigger',
        label: 'Manual Run Trigger',
        position: { x: 40, y: 140 },
        config: {
          samplePayload: {
            message: 'Summarize deployment readiness for client ops@arahint.ai with zero downtime.',
          },
        },
      },
      {
        id: 'a_pii',
        type: 'pii_guardrail',
        label: 'Input PII & Guardrail',
        position: { x: 320, y: 140 },
        config: {
          textExpression: '{{$json.message}}',
          direction: 'input',
          blockOnViolation: true,
        },
      },
      {
        id: 'a_agent',
        type: 'ai_agent',
        label: 'Arahint AI Agent',
        position: { x: 610, y: 140 },
        config: {
          modelId: 'pipe:host-python-pipe',
          systemPrompt: 'You are Arahint Intelligence (AI) Operations Reviewer.',
          promptTemplate: 'Review and summarize cleanly:\n{{$json.maskedText}}',
          temperature: 0.3,
          maxTokens: 1024,
          reasoningEffort: 'off',
          skillIds: [],
          collectionIds: [],
        },
      },
      {
        id: 'a_resp',
        type: 'respond_output',
        label: 'Audited Response',
        position: { x: 900, y: 140 },
        config: {
          statusCode: 200,
          responseJson:
            '{"model": "{{$json.aiModel}}", "tokens": "{{$json.aiTokens}}", "piiMasked": "{{$json.redactionCount}}", "reply": "{{$json.aiText}}"}',
        },
      },
    ],
    edges: [
      { id: 'ea1', source: 'a_trig', sourceHandle: 'main', target: 'a_pii' },
      { id: 'ea2', source: 'a_pii', sourceHandle: 'main', target: 'a_agent' },
      { id: 'ea3', source: 'a_agent', sourceHandle: 'main', target: 'a_resp' },
    ],
  },
  {
    id: 'tpl-revenue-digest-telegram',
    name: 'Revenue Intelligence → Telegram Group Alert',
    category: 'Multi-Stack Integrations',
    description:
      'Queries connected Read-Only SQL & ERP API via Smart Intent, formats an executive brief in Python 3, and dispatches to a Telegram Group/Channel (supports photo/chart + inline web link).',
    scheduleMinutes: 1440,
    nodes: [
      {
        id: 'rv_trig',
        type: 'schedule_trigger',
        label: 'Daily Revenue Schedule',
        position: { x: 40, y: 150 },
        config: {
          intervalMinutes: 1440,
          samplePayload: {
            question: 'ehh berapa revenue saya minggu ini?',
          },
        },
      },
      {
        id: 'rv_ds',
        type: 'data_source_query',
        label: 'Query Sales DB & ERP API',
        position: { x: 320, y: 150 },
        config: {
          mode: 'smart_intent',
          question: '{{$json.question}}',
        },
      },
      {
        id: 'rv_py',
        type: 'python_code',
        label: 'Format Executive Alert',
        position: { x: 600, y: 150 },
        config: {
          pythonCode: `answer = str(data.get("dataAnswer", ""))
metric = data.get("dataSummaryMetric", 0)
result = {
    "alertTitle": "Arahint Weekly Revenue Brief",
    "telegramText": f"📊 *Arahint Weekly Revenue Brief*\\n\\n{answer}",
    "metricValue": metric,
}`,
        },
      },
      {
        id: 'rv_tg',
        type: 'telegram_send',
        label: 'Telegram Group & Chart',
        position: { x: 880, y: 150 },
        config: {
          botToken: '',
          chatId: '-1001234567890',
          parseMode: 'Markdown',
          messageTemplate: '{{$json.telegramText}}',
          photoUrl: '',
          buttonText: 'Open Arahint Dashboard',
          buttonUrl: 'https://arahint.ai',
          dryRun: true,
        },
      },
      {
        id: 'rv_out',
        type: 'respond_output',
        label: 'Respond Summary',
        position: { x: 1160, y: 150 },
        config: {
          statusCode: 200,
          responseJson:
            '{"ok": true, "intent": "{{$json.dataIntent}}", "metric": "{{$json.metricValue}}", "telegramMethod": "{{$json.telegramMethod}}", "dryRun": "{{$json.telegramDryRun}}"}',
        },
      },
    ],
    edges: [
      { id: 'erv1', source: 'rv_trig', sourceHandle: 'main', target: 'rv_ds' },
      { id: 'erv2', source: 'rv_ds', sourceHandle: 'main', target: 'rv_py' },
      { id: 'erv3', source: 'rv_py', sourceHandle: 'main', target: 'rv_tg' },
      { id: 'erv4', source: 'rv_tg', sourceHandle: 'main', target: 'rv_out' },
    ],
  },
  {
    id: 'tpl-sre-prometheus-slack',
    name: 'Prometheus SRE Monitor → Slack / Discord',
    category: 'Multi-Stack Integrations',
    description:
      'Queries live Prometheus metrics (PromQL), evaluates system health, and pushes structured operational alerts to Slack or Discord.',
    scheduleMinutes: 15,
    nodes: [
      {
        id: 'sre_trig',
        type: 'schedule_trigger',
        label: '15m SRE Check',
        position: { x: 40, y: 140 },
        config: {
          intervalMinutes: 15,
          samplePayload: { promql: 'arahint_http_requests_total' },
        },
      },
      {
        id: 'sre_prom',
        type: 'data_source_query',
        label: 'Query Live Prometheus',
        position: { x: 330, y: 140 },
        config: {
          mode: 'source_query',
          sourceId: 'ds_arahint_prometheus',
          query: '{{$json.promql}}',
        },
      },
      {
        id: 'sre_slack',
        type: 'slack_notify',
        label: 'Slack Ops Alert',
        position: { x: 630, y: 140 },
        config: {
          webhookUrl: '',
          channel: '#sre-alerts',
          messageTemplate:
            'Arahint Prometheus Snapshot ({{$json.dataSource}}): {{$json.dataRowCount}} active metric series checked.',
          dryRun: true,
        },
      },
      {
        id: 'sre_out',
        type: 'respond_output',
        label: 'Return SRE Status',
        position: { x: 920, y: 140 },
        config: {
          statusCode: 200,
          responseJson:
            '{"ok": true, "source": "{{$json.dataSource}}", "series": "{{$json.dataRowCount}}", "slackDryRun": "{{$json.slackDryRun}}"}',
        },
      },
    ],
    edges: [
      { id: 'es1', source: 'sre_trig', sourceHandle: 'main', target: 'sre_prom' },
      { id: 'es2', source: 'sre_prom', sourceHandle: 'main', target: 'sre_slack' },
      { id: 'es3', source: 'sre_slack', sourceHandle: 'main', target: 'sre_out' },
    ],
  },
];

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapWorkflowRow(row: Record<string, unknown>): WorkflowRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    name: String(row.name),
    description: String(row.description || ''),
    status: row.status === 'active' ? 'active' : 'draft',
    webhookSlug: String(row.webhook_slug),
    webhookSecret: String(row.webhook_secret || ''),
    scheduleMinutes: Number(row.schedule_minutes || 0),
    nodes: safeJson<WorkflowNode[]>(row.nodes_json, []),
    edges: safeJson<WorkflowEdge[]>(row.edges_json, []),
    settings: safeJson<Record<string, unknown>>(row.settings_json, {}),
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapExecutionRow(row: Record<string, unknown>): WorkflowExecutionRecord {
  return {
    id: String(row.id),
    workflowId: String(row.workflow_id),
    workflowName: String(row.workflow_name),
    triggeredBy: String(row.triggered_by),
    triggerMode: (row.trigger_mode as WorkflowExecutionRecord['triggerMode']) || 'manual',
    status: (row.status as WorkflowExecutionRecord['status']) || 'success',
    input: safeJson<Record<string, unknown>>(row.input_json, {}),
    output: safeJson<Record<string, unknown>>(row.output_json, {}),
    nodeRuns: safeJson<WorkflowNodeRun[]>(row.node_runs_json, []),
    errorMessage: row.error_message ? String(row.error_message) : null,
    durationMs: Number(row.duration_ms || 0),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  };
}

export function ensureWorkflowsSchema(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      tenant_id TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      webhook_slug TEXT NOT NULL UNIQUE,
      webhook_secret TEXT NOT NULL DEFAULT '',
      schedule_minutes INTEGER NOT NULL DEFAULT 0,
      nodes_json TEXT NOT NULL DEFAULT '[]',
      edges_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT NOT NULL DEFAULT '{}',
      last_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_executions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      workflow_name TEXT NOT NULL,
      triggered_by TEXT NOT NULL,
      trigger_mode TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'success',
      input_json TEXT NOT NULL DEFAULT '{}',
      output_json TEXT NOT NULL DEFAULT '{}',
      node_runs_json TEXT NOT NULL DEFAULT '[]',
      error_message TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_workflows_webhook_slug ON workflows(webhook_slug);
    CREATE INDEX IF NOT EXISTS idx_workflows_owner_status_updated ON workflows(owner_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_exec_wf ON workflow_executions(workflow_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_exec_started ON workflow_executions(started_at DESC);
  `);

  const existing = db.prepare('SELECT COUNT(*) as c FROM workflows').get() as { c: number };
  if (existing.c === 0) {
    const admin = db
      .prepare("SELECT id, tenant_id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1")
      .get() as { id: string; tenant_id: string | null } | undefined;
    const ownerId = admin?.id || 'system';
    const tenantId = admin?.tenant_id || null;

    for (const tpl of WORKFLOW_TEMPLATES) {
      createWorkflowRecord({
        ownerId,
        tenantId,
        name: tpl.name,
        description: tpl.description,
        status: tpl.id === 'tpl-pii-support-triage' ? 'active' : 'draft',
        scheduleMinutes: tpl.scheduleMinutes,
        nodes: tpl.nodes,
        edges: tpl.edges,
      });
    }
  }
}

function mapWorkflowSummaryRow(row: Record<string, unknown>): WorkflowSummary {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    name: String(row.name),
    description: String(row.description || ''),
    status: row.status === 'active' ? 'active' : 'draft',
    webhookSlug: String(row.webhook_slug),
    scheduleMinutes: Number(row.schedule_minutes || 0),
    nodeCount: Number(row.node_count || 0),
    executionCount: Number(row.exec_count || 0),
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapExecutionSummaryRow(row: Record<string, unknown>): WorkflowExecutionSummary {
  return {
    id: String(row.id),
    workflowId: String(row.workflow_id),
    workflowName: String(row.workflow_name),
    triggeredBy: String(row.triggered_by),
    triggerMode: (row.trigger_mode as WorkflowExecutionSummary['triggerMode']) || 'manual',
    status: (row.status as WorkflowExecutionSummary['status']) || 'success',
    errorMessage: row.error_message ? String(row.error_message) : null,
    durationMs: Number(row.duration_ms || 0),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  };
}

/**
 * Strictly lists ONLY workflows owned by the given user (for both admin and non-admin users).
 */
export function listWorkflows(user?: { id: string; role?: string; tenantId?: string | null }): Array<
  WorkflowRecord & { executionCount: number }
> {
  if (!user?.id) return [];
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT w.*, COALESCE(ec.exec_count, 0) AS exec_count
       FROM workflows w
       LEFT JOIN (
         SELECT workflow_id, COUNT(*) AS exec_count
         FROM workflow_executions
         GROUP BY workflow_id
       ) ec ON ec.workflow_id = w.id
       WHERE w.owner_id = ?
       ORDER BY CASE WHEN w.status = 'active' THEN 0 ELSE 1 END, w.updated_at DESC`
    )
    .all(user.id) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    ...mapWorkflowRow(r),
    executionCount: Number(r.exec_count || 0),
  }));
}

/**
 * Fast lightweight summary listing for Automation Studio initial load.
 * Does NOT fetch or JSON.parse nodes_json, edges_json, or settings_json.
 */
export function listWorkflowSummariesForUser(userId: string): WorkflowSummary[] {
  if (!userId) return [];
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT w.id, w.owner_id, w.tenant_id, w.name, w.description, w.status,
              w.webhook_slug, w.schedule_minutes, w.last_run_at, w.created_at, w.updated_at,
              COALESCE(json_array_length(w.nodes_json), 0) AS node_count,
              COALESCE(ec.exec_count, 0) AS exec_count
       FROM workflows w
       LEFT JOIN (
         SELECT workflow_id, COUNT(*) AS exec_count
         FROM workflow_executions
         GROUP BY workflow_id
       ) ec ON ec.workflow_id = w.id
       WHERE w.owner_id = ?
       ORDER BY CASE WHEN w.status = 'active' THEN 0 ELSE 1 END, w.updated_at DESC`
    )
    .all(userId) as Array<Record<string, unknown>>;

  return rows.map(mapWorkflowSummaryRow);
}

export function countWorkflowExecutionsForUser(userId: string): number {
  if (!userId) return 0;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM workflow_executions e
       INNER JOIN workflows w ON w.id = e.workflow_id
       WHERE w.owner_id = ?`
    )
    .get(userId) as { total: number } | undefined;
  return Number(row?.total || 0);
}

export function getWorkflowById(id: string): WorkflowRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapWorkflowRow(row) : null;
}

export function getWorkflowByWebhookSlug(slug: string): WorkflowRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM workflows WHERE webhook_slug = ?').get(slug) as
    | Record<string, unknown>
    | undefined;
  return row ? mapWorkflowRow(row) : null;
}

export function listScheduledActiveWorkflows(): WorkflowRecord[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM workflows WHERE status = 'active' AND schedule_minutes > 0")
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapWorkflowRow);
}

export function createWorkflowRecord(input: {
  ownerId: string;
  tenantId?: string | null;
  name: string;
  description?: string;
  status?: 'active' | 'draft';
  webhookSlug?: string;
  webhookSecret?: string;
  scheduleMinutes?: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings?: Record<string, unknown>;
}): WorkflowRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const id = `wf_${crypto.randomBytes(8).toString('hex')}`;
  const slugBase = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);
  const webhookSlug =
    input.webhookSlug?.trim() ||
    `${slugBase || 'flow'}-${crypto.randomBytes(3).toString('hex')}`;

  db.prepare(
    `INSERT INTO workflows (
      id, owner_id, tenant_id, name, description, status, webhook_slug, webhook_secret,
      schedule_minutes, nodes_json, edges_json, settings_json, last_run_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
  ).run(
    id,
    input.ownerId,
    input.tenantId ?? null,
    input.name.trim() || 'Untitled Workflow',
    (input.description || '').trim(),
    input.status === 'active' ? 'active' : 'draft',
    webhookSlug,
    (input.webhookSecret || '').trim(),
    Math.max(0, Number(input.scheduleMinutes || 0)),
    JSON.stringify(input.nodes || []),
    JSON.stringify(input.edges || []),
    JSON.stringify(input.settings || {}),
    now,
    now
  );

  return getWorkflowById(id)!;
}

export function updateWorkflowRecord(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    status: 'active' | 'draft';
    webhookSecret: string;
    scheduleMinutes: number;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    settings: Record<string, unknown>;
    lastRunAt: string | null;
  }>
): WorkflowRecord | null {
  const existing = getWorkflowById(id);
  if (!existing) return null;

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE workflows
     SET name = ?, description = ?, status = ?, webhook_secret = ?, schedule_minutes = ?,
         nodes_json = ?, edges_json = ?, settings_json = ?, last_run_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.name !== undefined ? patch.name.trim() : existing.name,
    patch.description !== undefined ? patch.description.trim() : existing.description,
    patch.status !== undefined ? (patch.status === 'active' ? 'active' : 'draft') : existing.status,
    patch.webhookSecret !== undefined ? patch.webhookSecret.trim() : existing.webhookSecret,
    patch.scheduleMinutes !== undefined
      ? Math.max(0, Number(patch.scheduleMinutes || 0))
      : existing.scheduleMinutes,
    patch.nodes !== undefined ? JSON.stringify(patch.nodes) : JSON.stringify(existing.nodes),
    patch.edges !== undefined ? JSON.stringify(patch.edges) : JSON.stringify(existing.edges),
    patch.settings !== undefined
      ? JSON.stringify(patch.settings)
      : JSON.stringify(existing.settings),
    patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
    now,
    id
  );

  return getWorkflowById(id);
}

export function deleteWorkflowRecord(id: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function recordWorkflowExecution(input: {
  workflowId: string;
  workflowName: string;
  triggeredBy: string;
  triggerMode: 'manual' | 'webhook' | 'schedule' | 'api';
  status: 'success' | 'error';
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  nodeRuns: WorkflowNodeRun[];
  errorMessage: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
}): WorkflowExecutionRecord {
  const db = getDb();
  const id = `wfx_${crypto.randomBytes(8).toString('hex')}`;
  db.prepare(
    `INSERT INTO workflow_executions (
      id, workflow_id, workflow_name, triggered_by, trigger_mode, status,
      input_json, output_json, node_runs_json, error_message, duration_ms, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.workflowId,
    input.workflowName,
    input.triggeredBy,
    input.triggerMode,
    input.status,
    JSON.stringify(input.input || {}),
    JSON.stringify(input.output || {}),
    JSON.stringify(input.nodeRuns || []),
    input.errorMessage,
    Math.max(0, Math.round(input.durationMs)),
    input.startedAt,
    input.finishedAt
  );

  db.prepare('UPDATE workflows SET last_run_at = ? WHERE id = ?').run(
    input.finishedAt,
    input.workflowId
  );

  const row = db.prepare('SELECT * FROM workflow_executions WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return mapExecutionRow(row);
}

export function listWorkflowExecutions(
  workflowId?: string,
  limit = 40
): WorkflowExecutionRecord[] {
  const db = getDb();
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const rows = workflowId
    ? (db
        .prepare(
          'SELECT * FROM workflow_executions WHERE workflow_id = ? ORDER BY started_at DESC LIMIT ?'
        )
        .all(workflowId, safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM workflow_executions ORDER BY started_at DESC LIMIT ?')
        .all(safeLimit) as Array<Record<string, unknown>>);
  return rows.map(mapExecutionRow);
}

/**
 * Strictly owner-scoped lightweight execution list (omits heavy input_json, output_json, node_runs_json).
 */
export function listWorkflowExecutionsSummaryForUser(
  userId: string,
  workflowId?: string,
  limit = 40
): WorkflowExecutionSummary[] {
  if (!userId) return [];
  const db = getDb();
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const rows = workflowId
    ? (db
        .prepare(
          `SELECT e.id, e.workflow_id, e.workflow_name, e.triggered_by, e.trigger_mode,
                  e.status, e.error_message, e.duration_ms, e.started_at, e.finished_at
           FROM workflow_executions e
           INNER JOIN workflows w ON w.id = e.workflow_id
           WHERE w.owner_id = ? AND e.workflow_id = ?
           ORDER BY e.started_at DESC
           LIMIT ?`
        )
        .all(userId, workflowId, safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT e.id, e.workflow_id, e.workflow_name, e.triggered_by, e.trigger_mode,
                  e.status, e.error_message, e.duration_ms, e.started_at, e.finished_at
           FROM workflow_executions e
           INNER JOIN workflows w ON w.id = e.workflow_id
           WHERE w.owner_id = ?
           ORDER BY e.started_at DESC
           LIMIT ?`
        )
        .all(userId, safeLimit) as Array<Record<string, unknown>>);
  return rows.map(mapExecutionSummaryRow);
}

/**
 * Strictly owner-scoped full execution detail fetch (used on-demand when inspecting a run).
 */
export function getWorkflowExecutionByIdForUser(
  executionId: string,
  userId: string
): WorkflowExecutionRecord | null {
  if (!executionId || !userId) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT e.*
       FROM workflow_executions e
       INNER JOIN workflows w ON w.id = e.workflow_id
       WHERE e.id = ? AND w.owner_id = ?`
    )
    .get(executionId, userId) as Record<string, unknown> | undefined;
  return row ? mapExecutionRow(row) : null;
}

/**
 * Strictly owner-scoped full execution list (used when full payload is explicitly requested).
 */
export function listWorkflowExecutionsForUser(
  userId: string,
  workflowId?: string,
  limit = 40
): WorkflowExecutionRecord[] {
  if (!userId) return [];
  const db = getDb();
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const rows = workflowId
    ? (db
        .prepare(
          `SELECT e.*
           FROM workflow_executions e
           INNER JOIN workflows w ON w.id = e.workflow_id
           WHERE w.owner_id = ? AND e.workflow_id = ?
           ORDER BY e.started_at DESC
           LIMIT ?`
        )
        .all(userId, workflowId, safeLimit) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT e.*
           FROM workflow_executions e
           INNER JOIN workflows w ON w.id = e.workflow_id
           WHERE w.owner_id = ?
           ORDER BY e.started_at DESC
           LIMIT ?`
        )
        .all(userId, safeLimit) as Array<Record<string, unknown>>);
  return rows.map(mapExecutionRow);
}
