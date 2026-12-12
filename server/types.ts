export type UserRole = 'admin' | 'user';

export type WorkspaceSection =
  | 'chat'
  | 'workflows'
  | 'datasources'
  | 'models'
  | 'knowledge'
  | 'tools'
  | 'extensions'
  | 'governance'
  | 'observability'
  | 'connections'
  | 'tokens'
  | 'deployment';

export type NonAdminMenuId =
  | 'chat'
  | 'workflows'
  | 'models'
  | 'extensions'
  | 'governance'
  | 'tokens'
  | 'datasources'
  | 'knowledge'
  | 'tools';

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  plan: 'starter' | 'pro' | 'enterprise';
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface UserRecord {
  id: string;
  tenantId: string | null;
  name: string;
  email: string;
  role: UserRole;
  passwordHash: string;
  allowedModelIds: string[];
  allowedMenus: NonAdminMenuId[] | null;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  tenantId: string | null;
  tenantName?: string;
  name: string;
  email: string;
  role: UserRole;
  allowedModelIds: string[];
  allowedMenus: WorkspaceSection[];
  customAllowedMenus: NonAdminMenuId[] | null;
  createdAt: string;
}

export type TokenScope =
  | 'chat:write'
  | 'knowledge:read'
  | 'knowledge:write'
  | 'tools:execute'
  | 'models:read'
  | 'admin:provision';

export interface PersonalAccessTokenRecord {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  tokenHash: string;
  scopes: TokenScope[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export type ProviderType = 'gemini-builtin' | 'gemini' | 'openai-compatible' | 'ollama' | 'anthropic';

export interface ProviderRecord {
  id: string;
  userId: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  models: string[];
  enabled: boolean;
  isSystem: boolean;
  createdAt: string;
}

export interface PublicProvider {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  hasApiKey: boolean;
  models: string[];
  enabled: boolean;
  isSystem: boolean;
  createdAt: string;
}

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';

export interface ModelParameters {
  temperature?: number | null;
  topP?: number | null;
  topK?: number | null;
  maxTokens?: number | null;
  reasoningEffort?: ReasoningEffort;
  thinkingBudget?: number | null;
  presencePenalty?: number | null;
  frequencyPenalty?: number | null;
  seed?: number | null;
  stopSequences?: string[];
  customParams?: Record<string, unknown>;
}

export interface ModelProfileRecord {
  id: string;
  name: string;
  description: string;
  providerId: string;
  baseModelId: string;
  systemPrompt: string;
  knowledgeIds: string[];
  toolIds: string[];
  skillIds?: string[];
  modelParams?: ModelParameters;
  accessControl: 'public' | 'restricted';
  allowedUserIds: string[];
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AccessibleModelEntry {
  id: string;
  name: string;
  description: string;
  providerId: string;
  providerName: string;
  providerType: ProviderType | 'pipe-function';
  baseModelId: string;
  isProfile: boolean;
  isPipeFunction?: boolean;
  functionId?: string;
  systemPrompt?: string;
  knowledgeIds: string[];
  toolIds: string[];
  skillIds?: string[];
  modelParams?: ModelParameters;
  accessControl?: 'public' | 'restricted';
}

export interface KnowledgeCollection {
  id: string;
  userId: string;
  name: string;
  description: string;
  chunkSize: number;
  chunkOverlap: number;
  documentCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

export type StorageBackendType = 's3' | 'local';

export interface KnowledgeDocument {
  id: string;
  collectionId: string;
  userId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageBackend: StorageBackendType;
  storageKey: string;
  chunkCount: number;
  status: 'indexed' | 'error';
  createdAt: string;
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  collectionId: string;
  chunkIndex: number;
  content: string;
  tokenEstimate: number;
  embedding: number[] | null;
}

export interface RagCitation {
  chunkId: string;
  documentId: string;
  documentName: string;
  collectionId: string;
  collectionName: string;
  chunkIndex: number;
  score: number;
  excerpt: string;
}

export interface ToolParameterProperty {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  enum?: string[];
  items?: {
    type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  };
}

export interface ToolParametersSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

export interface ToolMethodMeta {
  name: string;
  description: string;
  parameters: ToolParametersSchema;
}

export interface ToolDefinitionRecord {
  id: string;
  userId: string;
  name: string;
  description: string;
  kind: 'builtin' | 'webhook' | 'python';
  webhookUrl: string;
  webhookMethod: 'POST' | 'GET';
  pythonCode: string;
  pythonEntrypoint: string;
  availableMethods?: ToolMethodMeta[];
  valves?: Record<string, unknown>;
  parameters: ToolParametersSchema;
  enabled: boolean;
  createdAt: string;
}

export interface ToolCallTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  durationMs: number;
  status: 'success' | 'error';
}

export interface ChatConversation {
  id: string;
  userId: string;
  title: string;
  modelId: string;
  providerId: string;
  systemPrompt: string;
  collectionIds: string[];
  toolIds: string[];
  skillIds?: string[];
  modelParams?: ModelParameters;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MessageGovernanceMeta {
  piiMaskedCount?: number;
  guardrailAction?: string;
  guardrailWarnings?: string[];
  appliedSkills?: string[];
  appliedFilters?: string[];
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
  latencyMs?: number;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'file';
  dataUrl?: string;
  extractedText?: string;
  truncated?: boolean;
}

export type ChatJobStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface ChatJobSnapshot {
  id: string;
  chatId: string;
  userId: string;
  modelId: string;
  status: ChatJobStatus;
  partialContent: string;
  reasoning: string;
  citations: RagCitation[];
  toolCalls: ToolCallTrace[];
  assistantMessageId?: string;
  errorMessage?: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string | null;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: ChatAttachment[];
  reasoning?: string;
  modelId?: string;
  citations?: RagCitation[];
  toolCalls?: ToolCallTrace[];
  governanceMeta?: MessageGovernanceMeta;
  createdAt: string;
}

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  instructions: string;
  tags: string[];
  enabled: boolean;
  isBuiltin: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type OpenWebUIFunctionType = 'filter' | 'pipe' | 'action';

export interface FunctionRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  type: OpenWebUIFunctionType;
  pythonCode: string;
  valves: Record<string, unknown>;
  isGlobal: boolean;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface UsageLogRecord {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  tenantId: string | null;
  modelId: string;
  providerId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: 'ok' | 'blocked_guardrail' | 'blocked_limit' | 'blocked_killswitch' | 'error';
  guardrailAction: string | null;
  piiMaskedCount: number;
  createdAt: string;
}

export interface StorageRuntimeSettings {
  backend: StorageBackendType;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3ForcePathStyle: boolean;
  s3Configured: boolean;
}

export type WorkflowNodeType =
  | 'manual_trigger'
  | 'webhook_trigger'
  | 'schedule_trigger'
  | 'chat_event_trigger'
  | 'ai_agent'
  | 'rag_search'
  | 'pii_guardrail'
  | 'ai_classifier'
  | 'if_condition'
  | 'switch_router'
  | 'merge_delay'
  | 'set_fields'
  | 'python_code'
  | 'http_request'
  | 'data_source_query'
  | 'telegram_send'
  | 'slack_notify'
  | 'discord_webhook'
  | 's3_storage'
  | 'github_jira_issue'
  | 'respond_output';

export type WorkflowEdgeHandle =
  | 'main'
  | 'true'
  | 'false'
  | 'branch_0'
  | 'branch_1'
  | 'fallback';

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  label: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
  disabled?: boolean;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  sourceHandle: WorkflowEdgeHandle;
  target: string;
}

export interface WorkflowRecord {
  id: string;
  ownerId: string;
  tenantId: string | null;
  name: string;
  description: string;
  status: 'active' | 'draft';
  webhookSlug: string;
  webhookSecret: string;
  scheduleMinutes: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  settings: Record<string, unknown>;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowNodeRun {
  nodeId: string;
  nodeLabel: string;
  nodeType: WorkflowNodeType;
  status: 'success' | 'error' | 'skipped';
  durationMs: number;
  branch?: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  error?: string;
}

export interface WorkflowSummary {
  id: string;
  ownerId: string;
  tenantId: string | null;
  name: string;
  description: string;
  status: 'active' | 'draft';
  webhookSlug: string;
  scheduleMinutes: number;
  nodeCount: number;
  executionCount: number;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowExecutionRecord {
  id: string;
  workflowId: string;
  workflowName: string;
  triggeredBy: string;
  triggerMode: 'manual' | 'webhook' | 'schedule' | 'api';
  status: 'running' | 'success' | 'error';
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  nodeRuns: WorkflowNodeRun[];
  errorMessage: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface WorkflowExecutionSummary {
  id: string;
  workflowId: string;
  workflowName: string;
  triggeredBy: string;
  triggerMode: 'manual' | 'webhook' | 'schedule' | 'api';
  status: 'running' | 'success' | 'error';
  errorMessage: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

export type AuditCategory =
  | 'auth'
  | 'chat'
  | 'governance'
  | 'datasource'
  | 'workflow'
  | 'admin'
  | 'knowledge'
  | 'tools'
  | 'system';

export type AuditSeverity = 'info' | 'warn' | 'error' | 'critical';
export type AuditOutcome = 'success' | 'denied' | 'blocked' | 'error';

export interface AuditLogRecord {
  id: string;
  requestId: string;
  timestamp: string;
  category: AuditCategory;
  action: string;
  severity: AuditSeverity;
  outcome: AuditOutcome;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  tenantId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  httpMethod: string | null;
  httpPath: string | null;
  httpStatus: number | null;
  ipAddress: string | null;
  userAgent: string | null;
  durationMs: number;
  summary: string;
  metadata: Record<string, unknown>;
}

export type DataSourceKind =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 'clickhouse'
  | 'mongodb'
  | 'redis'
  | 'elasticsearch'
  | 'graphql'
  | 'prometheus'
  | 's3_datalake'
  | 'rest_api';

export interface DataSourceEndpointDef {
  path: string;
  description: string;
  sampleParams?: Record<string, string>;
}

export interface DataSourceTableSchema {
  name: string;
  columns: string[];
  rowCountEstimate?: number;
}

export interface DataSourceRecord {
  id: string;
  name: string;
  kind: DataSourceKind;
  description: string;
  tags: string[];
  readOnly: true;
  connectionUri: string; // SQLite file path, postgres/mysql URL, or REST base URL
  authHeaderName: string;
  authHeaderValue: string; // Stored server-side only; masked in API responses
  endpoints: DataSourceEndpointDef[];
  tables: DataSourceTableSchema[];
  schemaSummary: string;
  enabled: boolean;
  lastTestedAt: string | null;
  lastStatus: 'connected' | 'error' | 'untested';
  lastError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicDataSourceRecord extends Omit<DataSourceRecord, 'connectionUri' | 'authHeaderValue'> {
  connectionDisplay: string;
  hasAuthSecret: boolean;
}


