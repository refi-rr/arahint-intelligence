import type {
  AccessibleModelEntry,
  AuditLogRecord,
  AuditLogStats,
  ChatAttachment,
  ChatConversation,
  ChatJobSnapshot,
  ChatMessage,
  DataSourceEndpointDef,
  DataSourceKind,
  DocumentChunkView,
  FunctionRecord,
  GuardrailRule,
  IntegrationPresetItem,
  KillSwitchState,
  KnowledgeCollection,
  KnowledgeDocument,
  ModelParameters,
  ModelProfile,
  NonAdminMenuId,
  OpenWebUIFunctionType,
  PersonalAccessToken,
  PgVectorRuntimeSettings,
  PiiRule,
  PrometheusSummaryPayload,
  ProviderType,
  PublicDataSourceRecord,
  PublicProvider,
  PublicUser,
  RagCitation,
  SkillRecord,
  SmartDataQueryResult,
  StorageRuntimeSettings,
  Tenant,
  TokenLimitRule,
  TokenScope,
  ToolCallTrace,
  ToolDefinition,
  ToolParametersSchema,
  UsageSummaryResponse,
  UserRole,
  WorkflowEdge,
  WorkflowExecutionRecord,
  WorkflowExecutionSummary,
  WorkflowNode,
  WorkflowRecord,
  WorkflowSummary,
  WorkflowTemplateSummary,
} from '../types';

// Hold active session Bearer token strictly in memory (never in localStorage/sessionStorage)
let sessionToken: string | null = null;

export function setAuthToken(token: string | null): void {
  sessionToken = token;
}

export function getAuthToken(): string | null {
  return sessionToken;
}

export function normalizeApiBaseUrl(rawBase: string): string {
  return String(rawBase || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '');
}

const API_BASE_URL = normalizeApiBaseUrl(String(import.meta.env.VITE_API_BASE_URL || ''));

export function resolveApiUrl(path: string, baseUrl: string = API_BASE_URL): string {
  if (/^https?:\/\//i.test(path)) return path;
  const cleanBase = normalizeApiBaseUrl(baseUrl);
  const cleanPath = (path.startsWith('/') ? path : `/${path}`).replace(
    /^\/api\/api(\/|$|\?)/i,
    '/api$1'
  );
  if (!cleanBase) return cleanPath;
  return `${cleanBase}${cleanPath}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (sessionToken) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(resolveApiUrl(path), {
    ...init,
    credentials: 'same-origin',
    headers,
  });

  const text = await resp.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!resp.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed with status ${resp.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export interface ChatStreamHandlers {
  onUserMessage?: (msg: ChatMessage, title: string) => void;
  onJobStarted?: (info: { jobId: string; chatId: string; modelId: string }) => void;
  onSnapshot?: (job: ChatJobSnapshot) => void;
  onCitations?: (citations: RagCitation[]) => void;
  onToolCall?: (trace: ToolCallTrace) => void;
  onReasoning?: (reasoning: string) => void;
  onDelta?: (delta: string) => void;
  onDone?: (msg: ChatMessage) => void;
  onStopped?: (payload: { jobId?: string; message?: ChatMessage | null }) => void;
  onError?: (error: string) => void;
  onStreamDisconnected?: () => void;
}

async function consumeChatSseResponse(
  resp: Response,
  handlers: ChatStreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  if (!resp.ok || !resp.body) {
    const errText = await resp.text();
    let msg = `Completion request failed (${resp.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // ignore
    }
    handlers.onError?.(msg);
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedTerminalEvent = false;

  try {
    while (true) {
      if (signal?.aborted) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        return;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIndex = buffer.indexOf('\n\n');
      while (sepIndex !== -1) {
        const rawBlock = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);

        let eventName = 'message';
        let dataLine = '';
        for (const line of rawBlock.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }

        if (dataLine) {
          try {
            const parsed = JSON.parse(dataLine);
            if (eventName === 'user_message') {
              handlers.onUserMessage?.(parsed.message, parsed.title);
            } else if (eventName === 'job_started') {
              handlers.onJobStarted?.(parsed);
            } else if (eventName === 'snapshot') {
              handlers.onSnapshot?.(parsed.job);
            } else if (eventName === 'citations') {
              handlers.onCitations?.(parsed.citations || []);
            } else if (eventName === 'tool_call') {
              handlers.onToolCall?.(parsed.trace);
            } else if (eventName === 'reasoning') {
              handlers.onReasoning?.(parsed.reasoning || '');
            } else if (eventName === 'delta') {
              handlers.onDelta?.(parsed.delta || '');
            } else if (eventName === 'done') {
              receivedTerminalEvent = true;
              handlers.onDone?.(parsed.message);
            } else if (eventName === 'stopped') {
              receivedTerminalEvent = true;
              handlers.onStopped?.(parsed);
            } else if (eventName === 'error') {
              receivedTerminalEvent = true;
              handlers.onError?.(parsed.error || 'Unknown streaming error');
            }
          } catch {
            // ignore malformed chunk
          }
        }

        sepIndex = buffer.indexOf('\n\n');
      }
    }
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return;
    }
    handlers.onStreamDisconnected?.();
    return;
  }

  if (!receivedTerminalEvent && !signal?.aborted) {
    handlers.onStreamDisconnected?.();
  }
}

export const api = {
  // Auth
  getAuthStatus: () =>
    request<{
      needsSetup: boolean;
      requiresBootstrapPasscode: boolean;
      geminiConfigured: boolean;
      publicRegistrationEnabled?: boolean;
    }>('/api/auth/status'),

  setupAdmin: (payload: {
    name: string;
    email: string;
    password: string;
    bootstrapPasscode?: string;
  }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: PublicUser }>('/api/v1/auths/signin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  getMe: () => request<{ user: PublicUser; authType: string }>('/api/auth/me'),

  // OpenAPI 3.1 Specification
  getOpenApiSpec: () => request<Record<string, unknown>>('/api/openapi.json'),

  // Admin: Tenants, Users, Per-User Model ACLs, and User API Key Provisioning
  listTenants: () => request<{ tenants: Tenant[] }>('/api/v1/admin/tenants'),

  createTenant: (payload: {
    name: string;
    slug?: string;
    plan?: 'starter' | 'pro' | 'enterprise';
    initialUser?: {
      name: string;
      email: string;
      password: string;
      role?: UserRole;
      allowedModelIds?: string[];
      generateApiKey?: boolean;
      apiKeyName?: string;
      scopes?: TokenScope[];
      expiresInDays?: number | null;
    };
  }) =>
    request<{
      tenant: Tenant;
      user: PublicUser | null;
      apiKey: { token: PersonalAccessToken; plaintext: string } | null;
    }>('/api/v1/admin/tenants', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteTenant: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/tenants/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listAdminUsers: () => request<{ users: PublicUser[] }>('/api/v1/admin/users'),

  createAdminUser: (payload: {
    tenantId?: string | null;
    name: string;
    email: string;
    password: string;
    role?: UserRole;
    allowedModelIds?: string[];
    generateApiKey?: boolean;
    apiKeyName?: string;
    scopes?: TokenScope[];
    expiresInDays?: number | null;
  }) =>
    request<{
      user: PublicUser;
      apiKey: { token: PersonalAccessToken; plaintext: string } | null;
    }>('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUserAllowedModels: (userId: string, allowedModelIds: string[]) =>
    request<{ user: PublicUser }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/models`, {
      method: 'PATCH',
      body: JSON.stringify({ allowedModelIds }),
    }),

  getNonAdminDefaultMenus: () =>
    request<{
      menus: NonAdminMenuId[];
      defaults: NonAdminMenuId[];
      configurable: NonAdminMenuId[];
    }>('/api/v1/admin/settings/non-admin-menus'),

  updateNonAdminDefaultMenus: (menus: NonAdminMenuId[]) =>
    request<{ menus: NonAdminMenuId[] }>('/api/v1/admin/settings/non-admin-menus', {
      method: 'PUT',
      body: JSON.stringify({ menus }),
    }),

  updateUserAllowedMenus: (userId: string, allowedMenus: NonAdminMenuId[] | null) =>
    request<{ user: PublicUser }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/menus`, {
      method: 'PATCH',
      body: JSON.stringify({ allowedMenus }),
    }),

  updateUserRole: (userId: string, role: UserRole) =>
    request<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),

  generateUserApiKey: (
    userId: string,
    payload: {
      name: string;
      scopes: TokenScope[];
      expiresInDays?: number | null;
    }
  ) =>
    request<{ token: PersonalAccessToken; plaintext: string }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/api-key`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  revokeUserApiKey: (userId: string, tokenId: string) =>
    request<{ ok: boolean }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/api-key/${encodeURIComponent(tokenId)}`,
      { method: 'DELETE' }
    ),

  // Tokens (Read-only for non-admins; Admin-only create/revoke)
  listTokens: () => request<{ tokens: PersonalAccessToken[] }>('/api/tokens'),

  createToken: (payload: {
    userId?: string;
    name: string;
    scopes: TokenScope[];
    expiresInDays?: number | null;
  }) =>
    request<{ token: PersonalAccessToken; plaintext: string }>('/api/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeToken: (id: string) =>
    request<{ ok: boolean }>(`/api/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Accessible Models & Mapped Model Profiles
  listAccessibleModels: () => request<{ models: AccessibleModelEntry[] }>('/api/models'),

  listModelProfiles: () => request<{ profiles: ModelProfile[] }>('/api/v1/models/profiles'),

  createModelProfile: (payload: {
    id: string;
    name: string;
    description?: string;
    providerId: string;
    baseModelId: string;
    systemPrompt?: string;
    knowledgeIds?: string[];
    toolIds?: string[];
    skillIds?: string[];
    modelParams?: ModelParameters;
    accessControl?: 'public' | 'restricted';
    allowedUserIds?: string[];
    enabled?: boolean;
  }) =>
    request<{ profile: ModelProfile }>('/api/v1/models/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateModelProfile: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      providerId: string;
      baseModelId: string;
      systemPrompt: string;
      knowledgeIds: string[];
      toolIds: string[];
      skillIds: string[];
      modelParams: ModelParameters;
      accessControl: 'public' | 'restricted';
      allowedUserIds: string[];
      enabled: boolean;
    }>
  ) =>
    request<{ profile: ModelProfile }>(`/api/v1/models/profiles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteModelProfile: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/models/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // AI Providers
  listProviders: () => request<{ providers: PublicProvider[] }>('/api/providers'),

  createProvider: (payload: {
    name: string;
    type: Exclude<ProviderType, 'gemini-builtin'>;
    baseUrl?: string;
    apiKey?: string;
    models: string[];
    enabled?: boolean;
  }) =>
    request<{ provider: PublicProvider }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProvider: (
    id: string,
    payload: Partial<{
      name: string;
      baseUrl: string;
      apiKey: string;
      models: string[];
      enabled: boolean;
    }>
  ) =>
    request<{ provider: PublicProvider }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  addProviderModels: (id: string, models: string[]) =>
    request<{ provider: PublicProvider }>(`/api/providers/${encodeURIComponent(id)}/models`, {
      method: 'POST',
      body: JSON.stringify({ models }),
    }),

  testProvider: (id: string) =>
    request<{ ok: boolean; models: string[]; message: string }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    ),

  discoverModels: (payload: {
    type: Exclude<ProviderType, 'gemini-builtin'> | 'gemini-builtin';
    baseUrl?: string;
    apiKey?: string;
    providerId?: string;
  }) =>
    request<{ ok: boolean; models: string[]; message: string }>('/api/providers/discover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteProvider: (id: string) =>
    request<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Knowledge Base & Storage
  listCollections: () =>
    request<{ collections: KnowledgeCollection[] }>('/api/knowledge/collections'),

  createCollection: (payload: {
    name: string;
    description: string;
    chunkSize?: number;
    chunkOverlap?: number;
  }) =>
    request<{ collection: KnowledgeCollection }>('/api/knowledge/collections', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCollection: (id: string) =>
    request<{ ok: boolean }>(`/api/knowledge/collections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listDocuments: (collectionId: string) =>
    request<{ documents: KnowledgeDocument[] }>(
      `/api/knowledge/collections/${encodeURIComponent(collectionId)}/documents`
    ),

  uploadDocumentFile: (collectionId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ document: KnowledgeDocument }>(
      `/api/knowledge/collections/${encodeURIComponent(collectionId)}/documents/upload`,
      { method: 'POST', body: form }
    );
  },

  createTextDocument: (
    collectionId: string,
    payload: { filename: string; content: string; mimeType?: string }
  ) =>
    request<{ document: KnowledgeDocument }>(
      `/api/knowledge/collections/${encodeURIComponent(collectionId)}/documents/text`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getDocumentChunks: (docId: string) =>
    request<{ document: KnowledgeDocument; chunks: DocumentChunkView[] }>(
      `/api/knowledge/documents/${encodeURIComponent(docId)}/chunks`
    ),

  downloadDocument: async (docId: string, filename: string): Promise<void> => {
    const headers: Record<string, string> = {};
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    const resp = await fetch(
      resolveApiUrl(`/api/knowledge/documents/${encodeURIComponent(docId)}/download`),
      {
        headers,
      }
    );
    if (!resp.ok) throw new Error('Unable to download document');
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await resp.json()) as { presignedUrl?: string };
      if (data.presignedUrl) {
        const a = document.createElement('a');
        a.href = data.presignedUrl;
        a.download = filename;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
        return;
      }
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  deleteDocument: (docId: string) =>
    request<{ ok: boolean }>(`/api/knowledge/documents/${encodeURIComponent(docId)}`, {
      method: 'DELETE',
    }),

  searchKnowledge: (payload: { query: string; collectionIds?: string[]; topK?: number }) =>
    request<{
      query: string;
      totalIndexedChunks: number;
      vectorEngine?: 'pgvector-hnsw' | 'embedded-hybrid';
      latencyMs?: number;
      matches: RagCitation[];
    }>('/api/knowledge/search', { method: 'POST', body: JSON.stringify(payload) }),

  getStorageSettings: () =>
    request<{ storage: StorageRuntimeSettings; pgvector?: PgVectorRuntimeSettings }>(
      '/api/knowledge/storage'
    ),

  updateStorageSettings: (payload: {
    enabled: boolean;
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
  }) =>
    request<{ storage: StorageRuntimeSettings; pgvector?: PgVectorRuntimeSettings }>(
      '/api/knowledge/storage',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),

  testStorageConnection: () =>
    request<{ ok: boolean; message: string }>('/api/knowledge/storage/test', {
      method: 'POST',
    }),

  updatePgVectorSettings: (payload: {
    enabled: boolean;
    host: string;
    port: number;
    database: string;
    user: string;
    password?: string;
    ssl?: boolean;
  }) =>
    request<{ pgvector: PgVectorRuntimeSettings }>('/api/knowledge/pgvector', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testPgVectorConnection: () =>
    request<{ ok: boolean; message: string; pgvectorStatus: PgVectorRuntimeSettings }>(
      '/api/knowledge/pgvector/test',
      { method: 'POST' }
    ),

  syncPgVectorChunks: () =>
    request<{ ok: boolean; syncedChunks: number; message: string; pgvector: PgVectorRuntimeSettings }>(
      '/api/knowledge/pgvector/sync',
      { method: 'POST' }
    ),

  // Tools (Python & Webhook)
  listTools: () => request<{ tools: ToolDefinition[] }>('/api/tools'),

  inspectPythonTool: (payload: { pythonCode: string; pythonEntrypoint?: string }) =>
    request<{
      entrypoint: string;
      availableEntrypoints: string[];
      description: string;
      parameters: ToolParametersSchema;
      hasValves: boolean;
      defaultValves?: Record<string, unknown>;
    }>('/api/tools/inspect-python', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createWebhookTool: (payload: {
    name: string;
    description: string;
    webhookUrl: string;
    webhookMethod: 'POST' | 'GET';
    parameters: ToolParametersSchema;
    enabled?: boolean;
  }) =>
    request<{ tool: ToolDefinition }>('/api/tools', {
      method: 'POST',
      body: JSON.stringify({ ...payload, kind: 'webhook' }),
    }),

  createPythonTool: (payload: {
    name?: string;
    description?: string;
    pythonCode: string;
    pythonEntrypoint?: string;
    valves?: Record<string, unknown>;
    enabled?: boolean;
  }) =>
    request<{ tool: ToolDefinition }>('/api/tools', {
      method: 'POST',
      body: JSON.stringify({ ...payload, kind: 'python' }),
    }),

  updateTool: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      webhookUrl: string;
      webhookMethod: 'POST' | 'GET';
      pythonCode: string;
      pythonEntrypoint: string;
      valves: Record<string, unknown>;
      parameters: ToolParametersSchema;
      enabled: boolean;
    }>
  ) =>
    request<{ tool: ToolDefinition }>(`/api/tools/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  executeTool: (id: string, args: Record<string, unknown>, entrypoint?: string) =>
    request<{ trace: ToolCallTrace }>(`/api/tools/${encodeURIComponent(id)}/execute`, {
      method: 'POST',
      body: JSON.stringify(entrypoint ? { args, entrypoint } : { args }),
    }),

  deleteTool: (id: string) =>
    request<{ ok: boolean }>(`/api/tools/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Skills
  listSkills: () => request<{ skills: SkillRecord[] }>('/api/skills'),

  createSkill: (payload: {
    slug: string;
    name: string;
    description?: string;
    category?: string;
    instructions: string;
    tags?: string[];
    enabled?: boolean;
  }) =>
    request<{ skill: SkillRecord }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSkill: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      category: string;
      instructions: string;
      tags: string[];
      enabled: boolean;
    }>
  ) =>
    request<{ skill: SkillRecord }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteSkill: (id: string) =>
    request<{ ok: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // OpenWebUI Python Functions (Filter / Pipe / Action)
  listFunctions: () => request<{ functions: FunctionRecord[] }>('/api/functions'),

  createFunction: (payload: {
    slug: string;
    name: string;
    description?: string;
    type: OpenWebUIFunctionType;
    pythonCode: string;
    valves?: Record<string, unknown>;
    isGlobal?: boolean;
    enabled?: boolean;
  }) =>
    request<{ function: FunctionRecord }>('/api/functions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateFunction: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      pythonCode: string;
      valves: Record<string, unknown>;
      isGlobal: boolean;
      enabled: boolean;
    }>
  ) =>
    request<{ function: FunctionRecord }>(`/api/functions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteFunction: (id: string) =>
    request<{ ok: boolean }>(`/api/functions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testFunction: (
    id: string,
    payload: { method?: 'inlet' | 'outlet' | 'pipe' | 'action'; body?: Record<string, unknown> }
  ) =>
    request<{ ok: boolean; skipped?: boolean; result?: unknown; error?: string; durationMs: number }>(
      `/api/functions/${encodeURIComponent(id)}/test`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  runActionFunction: (
    id: string,
    payload: { content: string; modelId?: string; chatId?: string; messageId?: string }
  ) =>
    request<{ ok: boolean; functionName: string; result: unknown; durationMs: number }>(
      `/api/functions/${encodeURIComponent(id)}/run-action`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // AI Governance: Token Usage, Limits, Guardrails, PII Masking & Kill Switch
  getGovernanceStatus: () =>
    request<{
      killSwitch: KillSwitchState;
      usage: {
        userDaily: number;
        userMonthly: number;
        tenantDaily: number;
        tenantMonthly: number;
        globalDaily: number;
        globalMonthly: number;
      };
      applicableLimits: TokenLimitRule[];
    }>('/api/governance/status'),

  getGovernanceUsage: () => request<UsageSummaryResponse>('/api/governance/usage'),

  listTokenLimits: () => request<{ limits: TokenLimitRule[] }>('/api/governance/limits'),

  upsertTokenLimit: (payload: {
    scopeType: 'global' | 'tenant' | 'user';
    scopeId: string;
    dailyTokenLimit: number | null;
    monthlyTokenLimit: number | null;
    maxTokensPerRequest: number | null;
    enabled: boolean;
  }) =>
    request<{ limit: TokenLimitRule }>('/api/governance/limits', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTokenLimit: (id: string) =>
    request<{ ok: boolean }>(`/api/governance/limits/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listGuardrails: () => request<{ guardrails: GuardrailRule[] }>('/api/governance/guardrails'),

  createGuardrail: (payload: {
    name: string;
    description?: string;
    ruleType: 'keyword' | 'regex';
    pattern: string;
    direction: 'input' | 'output' | 'both';
    action: 'block' | 'redact' | 'warn';
    blockMessage?: string;
    enabled?: boolean;
  }) =>
    request<{ guardrail: GuardrailRule }>('/api/governance/guardrails', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateGuardrail: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      pattern: string;
      direction: 'input' | 'output' | 'both';
      action: 'block' | 'redact' | 'warn';
      blockMessage: string;
      enabled: boolean;
    }>
  ) =>
    request<{ guardrail: GuardrailRule }>(`/api/governance/guardrails/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteGuardrail: (id: string) =>
    request<{ ok: boolean }>(`/api/governance/guardrails/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listPiiRules: () => request<{ piiRules: PiiRule[] }>('/api/governance/pii'),

  createPiiRule: (payload: {
    name: string;
    ruleType: 'custom_regex' | 'custom_keyword';
    pattern: string;
    replacement: string;
    direction: 'input' | 'output' | 'both';
    enabled?: boolean;
  }) =>
    request<{ piiRule: PiiRule }>('/api/governance/pii', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePiiRule: (
    id: string,
    payload: Partial<{
      name: string;
      pattern: string;
      replacement: string;
      direction: 'input' | 'output' | 'both';
      enabled: boolean;
    }>
  ) =>
    request<{ piiRule: PiiRule }>(`/api/governance/pii/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deletePiiRule: (id: string) =>
    request<{ ok: boolean }>(`/api/governance/pii/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getKillSwitch: () => request<{ killSwitch: KillSwitchState }>('/api/governance/kill-switch'),

  updateKillSwitch: (payload: Partial<KillSwitchState>) =>
    request<{ killSwitch: KillSwitchState }>('/api/governance/kill-switch', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testGovernancePolicy: (payload: { text: string; direction: 'input' | 'output' }) =>
    request<{
      originalText: string;
      direction: 'input' | 'output';
      pii: {
        maskedText: string;
        redactionCount: number;
        matches: Array<{ ruleName: string; count: number }>;
      };
      guardrails: {
        allowed: boolean;
        action: string;
        blockMessage: string | null;
        sanitizedText: string;
        hits: Array<{ ruleName: string; action: string; matchedSnippet: string }>;
      };
      finalText: string;
    }>('/api/governance/test-policy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Workflows & n8n-class Automation
  listWorkflows: () =>
    request<{ workflows: WorkflowRecord[]; templates: WorkflowTemplateSummary[] }>(
      '/api/workflows'
    ),

  listWorkflowsSummary: (selectedId?: string) => {
    const qs = new URLSearchParams({ summary: '1' });
    if (selectedId) qs.set('selectedId', selectedId);
    return request<{
      workflows: WorkflowSummary[];
      initialWorkflow: WorkflowRecord | null;
      templates: WorkflowTemplateSummary[];
      totalExecutionCount: number;
    }>(`/api/workflows?${qs.toString()}`);
  },

  getWorkflow: (id: string, options?: { includeExecutions?: boolean }) => {
    const suffix = options?.includeExecutions === false ? '?includeExecutions=0' : '';
    return request<{ workflow: WorkflowRecord; executions: WorkflowExecutionSummary[] }>(
      `/api/workflows/${encodeURIComponent(id)}${suffix}`
    );
  },

  createWorkflow: (payload: {
    name?: string;
    description?: string;
    templateId?: string;
    status?: 'active' | 'draft';
    scheduleMinutes?: number;
    webhookSecret?: string;
    nodes?: WorkflowNode[];
    edges?: WorkflowEdge[];
  }) =>
    request<{ workflow: WorkflowRecord }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWorkflow: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      status: 'active' | 'draft';
      webhookSecret: string;
      scheduleMinutes: number;
      nodes: WorkflowNode[];
      edges: WorkflowEdge[];
      settings: Record<string, unknown>;
    }>
  ) =>
    request<{ workflow: WorkflowRecord }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteWorkflow: (id: string) =>
    request<{ ok: boolean }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  executeWorkflow: (
    id: string,
    payload?: {
      input?: Record<string, unknown>;
      nodes?: WorkflowNode[];
      edges?: WorkflowEdge[];
    }
  ) =>
    request<{ execution: WorkflowExecutionRecord }>(
      `/api/workflows/${encodeURIComponent(id)}/execute`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    ),

  listWorkflowExecutions: (workflowId?: string) =>
    request<{ executions: WorkflowExecutionRecord[] }>(
      workflowId
        ? `/api/workflows/${encodeURIComponent(workflowId)}/executions`
        : '/api/workflows/executions'
    ),

  listWorkflowExecutionsSummary: (workflowId?: string, limit = 40) => {
    const qs = new URLSearchParams({ summary: '1', limit: String(limit) });
    const base = workflowId
      ? `/api/workflows/${encodeURIComponent(workflowId)}/executions`
      : '/api/workflows/executions';
    return request<{ executions: WorkflowExecutionSummary[] }>(`${base}?${qs.toString()}`);
  },

  getWorkflowExecutionDetail: (executionId: string) =>
    request<{ execution: WorkflowExecutionRecord }>(
      `/api/workflows/executions/${encodeURIComponent(executionId)}`
    ),

  // Chats
  listChats: () =>
    request<{ chats: ChatConversation[]; activeJobs?: ChatJobSnapshot[] }>('/api/chats'),

  createChat: (payload?: {
    title?: string;
    modelId?: string;
    providerId?: string;
    systemPrompt?: string;
    collectionIds?: string[];
    toolIds?: string[];
    skillIds?: string[];
    modelParams?: ModelParameters;
  }) =>
    request<{ chat: ChatConversation }>('/api/chats', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  getChat: (id: string) =>
    request<{
      chat: ChatConversation;
      messages: ChatMessage[];
      activeJob?: ChatJobSnapshot | null;
      failedJob?: ChatJobSnapshot | null;
    }>(`/api/chats/${encodeURIComponent(id)}`),

  uploadChatAttachments: (files: File[]) => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f);
    }
    return request<{ attachments: ChatAttachment[] }>('/api/chats/attachments/upload', {
      method: 'POST',
      body: form,
    });
  },

  updateChat: (
    id: string,
    payload: Partial<{
      title: string;
      modelId: string;
      providerId: string;
      systemPrompt: string;
      collectionIds: string[];
      toolIds: string[];
      skillIds: string[];
      modelParams: ModelParameters;
      pinned: boolean;
    }>
  ) =>
    request<{ chat: ChatConversation }>(`/api/chats/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteChat: (id: string) =>
    request<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  stopChatJob: (chatId: string, jobId: string) =>
    request<{ ok: boolean; job: ChatJobSnapshot | null; savedMessage: ChatMessage | null }>(
      `/api/chats/${encodeURIComponent(chatId)}/jobs/${encodeURIComponent(jobId)}/stop`,
      { method: 'POST' }
    ),

  attachChatJobStream: async (
    chatId: string,
    jobId: string,
    handlers: ChatStreamHandlers,
    signal?: AbortSignal
  ): Promise<void> => {
    const headers: Record<string, string> = {};
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    const resp = await fetch(
      resolveApiUrl(`/api/chats/${encodeURIComponent(chatId)}/jobs/${encodeURIComponent(jobId)}/stream`),
      {
        method: 'GET',
        credentials: 'same-origin',
        headers,
        signal,
      }
    );
    await consumeChatSseResponse(resp, handlers, signal);
  },

  streamCompletion: async (
    chatId: string,
    payload: {
      message: string;
      attachments?: ChatAttachment[];
      modelId?: string;
      providerId?: string;
      collectionIds?: string[];
      toolIds?: string[];
      skillIds?: string[];
      modelParams?: ModelParameters;
      systemPrompt?: string;
    },
    handlers: ChatStreamHandlers,
    signal?: AbortSignal
  ): Promise<void> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;

    const resp = await fetch(
      resolveApiUrl(`/api/chats/${encodeURIComponent(chatId)}/completions`),
      {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(payload),
        signal,
      }
    );
    await consumeChatSseResponse(resp, handlers, signal);
  },

  // Observability: Prometheus Metrics & Comprehensive Audit Trail (Admin)
  getPrometheusSummary: () =>
    request<PrometheusSummaryPayload>('/api/observability/metrics-summary'),

  listAuditLogs: (params?: {
    category?: string;
    severity?: string;
    outcome?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    if (params?.severity && params.severity !== 'all') qs.set('severity', params.severity);
    if (params?.outcome && params.outcome !== 'all') qs.set('outcome', params.outcome);
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ logs: AuditLogRecord[]; total: number; stats: AuditLogStats }>(
      `/api/observability/audit-logs${suffix}`
    );
  },

  exportAuditLogsBlob: async (params: {
    format: 'jsonl' | 'csv';
    category?: string;
    severity?: string;
    outcome?: string;
    search?: string;
  }): Promise<string> => {
    const qs = new URLSearchParams({ format: params.format });
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.severity && params.severity !== 'all') qs.set('severity', params.severity);
    if (params.outcome && params.outcome !== 'all') qs.set('outcome', params.outcome);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    const headers: Record<string, string> = {};
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    const resp = await fetch(
      resolveApiUrl(`/api/observability/audit-logs/export?${qs.toString()}`),
      { headers }
    );
    if (!resp.ok) throw new Error(`Export failed (${resp.status})`);
    return resp.text();
  },

  // Read-Only Multi-Stack Data Connectors & n8n-Style Integration Catalog
  listIntegrationCatalog: () =>
    request<{ presets: IntegrationPresetItem[] }>('/api/datasources/catalog'),

  listDataSources: () => request<{ sources: PublicDataSourceRecord[] }>('/api/datasources'),

  createDataSource: (payload: {
    name: string;
    kind: DataSourceKind;
    description: string;
    tags: string[];
    connectionUri: string;
    authHeaderName?: string;
    authHeaderValue?: string;
    endpoints?: DataSourceEndpointDef[];
    enabled?: boolean;
  }) =>
    request<{ source: PublicDataSourceRecord }>('/api/datasources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDataSource: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      tags: string[];
      connectionUri: string;
      authHeaderName: string;
      authHeaderValue: string;
      endpoints: DataSourceEndpointDef[];
      enabled: boolean;
    }>
  ) =>
    request<{ source: PublicDataSourceRecord }>(`/api/datasources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteDataSource: (id: string) =>
    request<{ ok: boolean }>(`/api/datasources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testDataSource: (id: string) =>
    request<{
      ok: boolean;
      message: string;
      durationMs: number;
      source: PublicDataSourceRecord;
    }>(`/api/datasources/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),

  runReadOnlySourceQuery: async (
    id: string,
    payload: {
      sql?: string;
      query?: string;
      promql?: string;
      command?: string;
      prefixOrKey?: string;
      endpointPath?: string;
      queryParams?: Record<string, string>;
    }
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    const resp = await fetch(
      resolveApiUrl(`/api/datasources/${encodeURIComponent(id)}/query`),
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      }
    );
    const data = await resp.json().catch(() => ({}));
    return { httpStatus: resp.status, ok: resp.ok, data };
  },

  runSmartDataQuery: (question: string) =>
    request<SmartDataQueryResult>('/api/datasources/smart-query', {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
};
