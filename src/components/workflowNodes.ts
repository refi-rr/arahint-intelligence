import type { WorkflowEdgeHandle, WorkflowNode, WorkflowNodeType } from '../types';

export type NodeCategory =
  | 'Triggers'
  | 'AI & Governance'
  | 'Integrations'
  | 'Flow Control'
  | 'Code & Actions';

export interface NodeCatalogEntry {
  type: WorkflowNodeType;
  label: string;
  shortDesc: string;
  category: NodeCategory;
  accentText: string;
  isTrigger?: boolean;
  outputHandles: Array<{ id: WorkflowEdgeHandle; label: string }>;
  defaultConfig: () => Record<string, unknown>;
}

export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 96;

export const NODE_CATALOG: NodeCatalogEntry[] = [
  {
    type: 'manual_trigger',
    label: 'Manual Trigger',
    shortDesc: 'Run workflow on demand with JSON payload',
    category: 'Triggers',
    accentText: 'text-blue-600 dark:text-blue-400',
    isTrigger: true,
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      samplePayload: { message: 'Run Arahint Intelligence workflow check' },
    }),
  },
  {
    type: 'webhook_trigger',
    label: 'Webhook Trigger',
    shortDesc: 'Receive live HTTP POST/GET webhook calls',
    category: 'Triggers',
    accentText: 'text-blue-600 dark:text-blue-400',
    isTrigger: true,
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      samplePayload: { event: 'ticket.created', message: 'Customer inquiry payload' },
    }),
  },
  {
    type: 'schedule_trigger',
    label: 'Schedule Trigger',
    shortDesc: 'Auto-run on host interval (1m, 15m, 1h, 24h)',
    category: 'Triggers',
    accentText: 'text-blue-600 dark:text-blue-400',
    isTrigger: true,
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      intervalMinutes: 60,
      samplePayload: { query: 'Summarize latest operational metrics' },
    }),
  },
  {
    type: 'chat_event_trigger',
    label: 'Event Trigger',
    shortDesc: 'Start from structured workspace event JSON',
    category: 'Triggers',
    accentText: 'text-blue-600 dark:text-blue-400',
    isTrigger: true,
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      samplePayload: { source: 'workspace', message: 'New knowledge document uploaded' },
    }),
  },
  {
    type: 'ai_agent',
    label: 'AI Agent',
    shortDesc: 'Invoke any Arahint model, profile, or Pipe',
    category: 'AI & Governance',
    accentText: 'text-indigo-600 dark:text-indigo-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      modelId: 'pipe:host-python-pipe',
      systemPrompt: 'You are an Arahint Intelligence (AI) automation agent.',
      promptTemplate: '{{$json.message}}',
      temperature: 0.4,
      maxTokens: 1024,
      reasoningEffort: 'off',
      skillIds: [],
      collectionIds: [],
    }),
  },
  {
    type: 'rag_search',
    label: 'RAG Knowledge Search',
    shortDesc: 'Retrieve grounded chunks from Knowledge Base',
    category: 'AI & Governance',
    accentText: 'text-indigo-600 dark:text-indigo-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      queryExpression: '{{$json.query}}',
      collectionIds: [],
      topK: 4,
    }),
  },
  {
    type: 'pii_guardrail',
    label: 'PII Mask & Guardrail',
    shortDesc: 'Redact PII & enforce live guardrail policies',
    category: 'AI & Governance',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      textExpression: '{{$json.message}}',
      direction: 'input',
      blockOnViolation: false,
    }),
  },
  {
    type: 'ai_classifier',
    label: 'Text Classifier',
    shortDesc: 'Classify intent/urgency for branch routing',
    category: 'AI & Governance',
    accentText: 'text-indigo-600 dark:text-indigo-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      textExpression: '{{$json.message}}',
      categories: 'urgent, billing, technical, general',
    }),
  },
  {
    type: 'if_condition',
    label: 'IF Condition',
    shortDesc: 'Split flow into True and False branches',
    category: 'Flow Control',
    accentText: 'text-amber-600 dark:text-amber-400',
    outputHandles: [
      { id: 'true', label: 'True' },
      { id: 'false', label: 'False' },
    ],
    defaultConfig: () => ({
      leftValue: '{{$json.classification}}',
      operator: 'equals',
      rightValue: 'urgent',
    }),
  },
  {
    type: 'switch_router',
    label: 'Switch Router',
    shortDesc: 'Route items across multiple named paths',
    category: 'Flow Control',
    accentText: 'text-amber-600 dark:text-amber-400',
    outputHandles: [
      { id: 'branch_0', label: 'Case A' },
      { id: 'branch_1', label: 'Case B' },
      { id: 'fallback', label: 'Fallback' },
    ],
    defaultConfig: () => ({
      fieldExpression: '{{$json.classification}}',
      case0Value: 'billing',
      case1Value: 'technical',
    }),
  },
  {
    type: 'merge_delay',
    label: 'Merge / Delay',
    shortDesc: 'Join upstream branches or pause briefly',
    category: 'Flow Control',
    accentText: 'text-amber-600 dark:text-amber-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      delayMs: 0,
    }),
  },
  {
    type: 'set_fields',
    label: 'Edit Fields (Set)',
    shortDesc: 'Map & enrich JSON using {{$json}} expressions',
    category: 'Code & Actions',
    accentText: 'text-slate-700 dark:text-zinc-300',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      keepExisting: true,
      fields: { processed: true, owner: 'Arahint AI' },
    }),
  },
  {
    type: 'python_code',
    label: 'Python 3 Code',
    shortDesc: 'Transform JSON inside isolated host Python 3',
    category: 'Code & Actions',
    accentText: 'text-slate-700 dark:text-zinc-300',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      pythonCode: `text = str(data.get("message", ""))
result = {
    "word_count": len(text.split()),
    "upper_preview": text[:80].upper(),
}`,
    }),
  },
  {
    type: 'http_request',
    label: 'HTTP Request',
    shortDesc: 'Call external REST APIs or webhooks',
    category: 'Code & Actions',
    accentText: 'text-slate-700 dark:text-zinc-300',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      method: 'POST',
      url: 'https://httpbin.org/post',
      headersJson: '{}',
      bodyJson: '{"message": "{{$json.message}}"}',
    }),
  },
  {
    type: 'data_source_query',
    label: 'Query Data Source',
    shortDesc: 'Run Read-Only DB/PromQL/API or Smart Intent query',
    category: 'Integrations',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      mode: 'smart_intent',
      question: '{{$json.question}}',
      sourceId: '',
      query: '',
      endpointPath: '',
    }),
  },
  {
    type: 'telegram_send',
    label: 'Telegram Bot',
    shortDesc: 'Send alert or chart photo to DM, Group (-100) or Topic',
    category: 'Integrations',
    accentText: 'text-sky-600 dark:text-sky-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      botToken: '',
      chatId: '-1001234567890',
      messageThreadId: '',
      parseMode: 'Markdown',
      messageTemplate: '{{$json.message}}',
      photoUrl: '',
      buttonText: 'Open Radar in Web',
      buttonUrl: 'https://arahint.ai',
      dryRun: true,
    }),
  },
  {
    type: 'slack_notify',
    label: 'Slack Alert',
    shortDesc: 'Dispatch operational alert to Slack Webhook',
    category: 'Integrations',
    accentText: 'text-sky-600 dark:text-sky-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      webhookUrl: '',
      channel: '#ops-alerts',
      messageTemplate: '{{$json.message}}',
      dryRun: true,
    }),
  },
  {
    type: 'discord_webhook',
    label: 'Discord Webhook',
    shortDesc: 'Post rich embed notification to Discord channel',
    category: 'Integrations',
    accentText: 'text-sky-600 dark:text-sky-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      webhookUrl: '',
      username: 'Arahint Intelligence',
      embedTitle: 'Arahint Live Signal',
      messageTemplate: '{{$json.message}}',
      dryRun: true,
    }),
  },
  {
    type: 's3_storage',
    label: 'S3 / MinIO Lake',
    shortDesc: 'Read-only bucket list & JSON/CSV object preview',
    category: 'Integrations',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      sourceId: '',
      prefixOrKey: 'reports/',
    }),
  },
  {
    type: 'github_jira_issue',
    label: 'GitHub / Jira Issue',
    shortDesc: 'Create issue or incident ticket via API',
    category: 'Integrations',
    accentText: 'text-sky-600 dark:text-sky-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      provider: 'github',
      endpointUrl: 'https://api.github.com/repos/org/repo/issues',
      authToken: '',
      issueTitle: '{{$json.headline}}',
      issueBody: '{{$json.message}}',
      dryRun: true,
    }),
  },
  {
    type: 'respond_output',
    label: 'Respond JSON',
    shortDesc: 'Return final workflow & webhook payload',
    category: 'Code & Actions',
    accentText: 'text-emerald-600 dark:text-emerald-400',
    outputHandles: [{ id: 'main', label: 'Out' }],
    defaultConfig: () => ({
      statusCode: 200,
      responseJson: '{"ok": true, "result": "{{$json.message}}"}',
    }),
  },
];

export const NODE_CATEGORIES: NodeCategory[] = [
  'Triggers',
  'Integrations',
  'AI & Governance',
  'Flow Control',
  'Code & Actions',
];

export function getCatalogEntry(type: WorkflowNodeType): NodeCatalogEntry {
  return NODE_CATALOG.find((c) => c.type === type) || NODE_CATALOG[0];
}

export function getOutputPortPosition(
  node: WorkflowNode,
  handle: WorkflowEdgeHandle
): { x: number; y: number } {
  const entry = getCatalogEntry(node.type);
  const handles = entry.outputHandles;
  const idx = Math.max(
    0,
    handles.findIndex((h) => h.id === handle)
  );
  const count = handles.length;
  const fraction = count === 1 ? 0.5 : (idx + 1) / (count + 1);
  return {
    x: node.position.x + NODE_WIDTH,
    y: node.position.y + Math.round(NODE_HEIGHT * fraction),
  };
}

export function getInputPortPosition(node: WorkflowNode): { x: number; y: number } {
  return {
    x: node.position.x,
    y: node.position.y + Math.round(NODE_HEIGHT / 2),
  };
}

export function computeBezierEdge(
  from: { x: number; y: number },
  to: { x: number; y: number }
): { path: string; midX: number; midY: number } {
  const dx = Math.max(Math.abs(to.x - from.x) * 0.5, 64);
  const c1x = from.x + dx;
  const c1y = from.y;
  const c2x = to.x - dx;
  const c2y = to.y;
  const path = `M ${from.x} ${from.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${to.x} ${to.y}`;
  const midX = 0.125 * from.x + 0.375 * c1x + 0.375 * c2x + 0.125 * to.x;
  const midY = 0.125 * from.y + 0.375 * c1y + 0.375 * c2y + 0.125 * to.y;
  return { path, midX, midY };
}
