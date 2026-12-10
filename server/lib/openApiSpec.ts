export function buildOpenApiDocument(serverUrl: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Arahint Intelligence (AI) — OpenWebUI-Compatible, Governance & Workflow Automation API',
      version: '1.1.0',
      description:
        'Arahint Intelligence (AI) API specification covering multi-provider chat completions, model-to-knowledge/tools/skills profiles, Python tools & functions, RAG search, AI governance (usage, quotas, guardrails, PII masking, kill switch), n8n-style workflow automation & webhooks, and Admin Tenant/User provisioning.',
    },
    servers: [{ url: serverUrl, description: 'Host Express Server' }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Session JWT or Personal Access Token (odk_...)',
          description:
            'Authenticate using an Admin/User session Bearer token or an Admin-minted User API Key (odk_...). Admin provisioning endpoints require role=admin.',
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      '/api/v1/auths/signin': {
        post: {
          tags: ['OpenWebUI Auth'],
          summary: 'Sign in with email & password (OpenWebUI compatible)',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'password'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Returns Bearer token and authenticated user profile' } },
        },
      },
      '/api/v1/models': {
        get: {
          tags: ['OpenWebUI Models'],
          summary: 'List models & mapped profiles permitted for the authenticated user (ACL enforced)',
          responses: {
            '200': { description: 'OpenWebUI / OpenAI-compatible list of authorized models with mapped knowledge & tools' },
          },
        },
      },
      '/api/v1/chat/completions': {
        post: {
          tags: ['OpenWebUI Chat'],
          summary: 'Run multi-provider chat completion with automatic Model ACL, RAG & Python/Webhook Tool Calling',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['model', 'messages'],
                  properties: {
                    model: { type: 'string', description: 'Authorized base model ID or mapped Model Profile ID' },
                    messages: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['role', 'content'],
                        properties: {
                          role: { type: 'string', enum: ['system', 'user', 'assistant'] },
                          content: { type: 'string' },
                        },
                      },
                    },
                    collection_ids: { type: 'array', items: { type: 'string' } },
                    tool_ids: { type: 'array', items: { type: 'string' } },
                    enable_tools: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'OpenAI/OpenWebUI completion object with citations and tool call traces' },
            '403': { description: 'User is not authorized to access the requested model' },
          },
        },
      },
      '/api/v1/models/profiles': {
        get: {
          tags: ['Model Mapping & ACL (Admin)'],
          summary: 'List custom model profiles mapped to Knowledge Collections, Tools, and User ACLs',
          responses: { '200': { description: 'Model profile list' } },
        },
        post: {
          tags: ['Model Mapping & ACL (Admin)'],
          summary: 'Admin-only: Create a mapped Model Profile binding Knowledge Collections, Tools & User Access Control',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id', 'name', 'providerId', 'baseModelId'],
                  properties: {
                    id: { type: 'string', example: 'finance-rag-assistant' },
                    name: { type: 'string', example: 'Finance RAG Assistant' },
                    description: { type: 'string' },
                    providerId: { type: 'string' },
                    baseModelId: { type: 'string', example: 'gemini-4-hydrogen' },
                    systemPrompt: { type: 'string' },
                    knowledgeIds: { type: 'array', items: { type: 'string' } },
                    toolIds: { type: 'array', items: { type: 'string' } },
                    accessControl: { type: 'string', enum: ['public', 'restricted'] },
                    allowedUserIds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Created model profile' }, '403': { description: 'Admin required' } },
        },
      },
      '/api/v1/admin/tenants': {
        get: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: List all registered tenants with user counts',
          responses: { '200': { description: 'Tenant directory' }, '403': { description: 'Admin required' } },
        },
        post: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: Register a new tenant and optionally provision an initial user, model ACLs, and API key',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', example: 'Acme Engineering' },
                    slug: { type: 'string', example: 'acme-eng' },
                    plan: { type: 'string', enum: ['starter', 'pro', 'enterprise'] },
                    initialUser: {
                      type: 'object',
                      properties: {
                        name: { type: 'string' },
                        email: { type: 'string', format: 'email' },
                        password: { type: 'string', minLength: 8 },
                        allowedModelIds: { type: 'array', items: { type: 'string' } },
                        generateApiKey: { type: 'boolean' },
                        apiKeyName: { type: 'string' },
                        scopes: { type: 'array', items: { type: 'string' } },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Tenant registered (includes one-time plaintext apiKey if requested)' },
            '403': { description: 'Admin required' },
          },
        },
      },
      '/api/v1/admin/users': {
        get: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: List all users across tenants with their model ACLs and active API keys',
          responses: { '200': { description: 'User directory' } },
        },
        post: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: Create a user under a tenant with explicit allowed models and optional initial API key',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'email', 'password'],
                  properties: {
                    tenantId: { type: 'string', nullable: true },
                    name: { type: 'string' },
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string', minLength: 8 },
                    role: { type: 'string', enum: ['admin', 'user'] },
                    allowedModelIds: { type: 'array', items: { type: 'string' } },
                    generateApiKey: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Created user and optional one-time API key' } },
        },
      },
      '/api/v1/admin/users/{id}/models': {
        patch: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: Configure which models and mapped profiles a specific user can access',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['allowedModelIds'],
                  properties: {
                    allowedModelIds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Updated per-user model ACL' } },
        },
      },
      '/api/v1/admin/users/{id}/api-key': {
        post: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: Generate a scoped API key (odk_...) for a specific user (non-admins receive 403)',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'scopes'],
                  properties: {
                    name: { type: 'string', example: 'Production Backend Key' },
                    scopes: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: [
                          'chat:write',
                          'models:read',
                          'knowledge:read',
                          'knowledge:write',
                          'tools:execute',
                          'admin:provision',
                        ],
                      },
                    },
                    expiresInDays: { type: 'integer', nullable: true },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Returns masked token record and one-time plaintext API key' },
            '403': { description: 'Admin privileges required' },
          },
        },
      },
      '/api/v1/admin/users/{id}/api-key/{tokenId}': {
        delete: {
          tags: ['Admin Tenant & User Provisioning'],
          summary: 'Admin-only: Revoke an existing user API key',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'tokenId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Token revoked' } },
        },
      },
      '/api/tools': {
        post: {
          tags: ['Python & Webhook Tools (Admin)'],
          summary: 'Admin-only: Register an OpenWebUI-style Python `class Tools:` script or HTTPS webhook tool',
          responses: { '201': { description: 'Tool registered with extracted JSON Schema' } },
        },
      },
      '/api/v1/skills': {
        get: {
          tags: ['OpenWebUI Skills'],
          summary: 'List reusable instruction Skills attachable to models or chats',
          responses: { '200': { description: 'Skill list' } },
        },
        post: {
          tags: ['OpenWebUI Skills'],
          summary: 'Admin-only: Create a reusable Markdown instruction Skill',
          responses: { '201': { description: 'Skill created' }, '403': { description: 'Admin required' } },
        },
      },
      '/api/v1/functions': {
        get: {
          tags: ['OpenWebUI Functions (Filter / Pipe / Action)'],
          summary: 'List OpenWebUI Python Functions (Filter, Pipe, Action)',
          responses: { '200': { description: 'Function list' } },
        },
        post: {
          tags: ['OpenWebUI Functions (Filter / Pipe / Action)'],
          summary: 'Admin-only: Register a sandboxed Python Filter, Pipe, or Action function',
          responses: { '201': { description: 'Function registered' }, '403': { description: 'Admin required' } },
        },
      },
      '/api/v1/governance/usage': {
        get: {
          tags: ['AI Governance & Safety'],
          summary: 'Get token usage analytics, cost estimates, guardrail blocks, and PII redaction telemetry',
          responses: { '200': { description: 'Usage summary and recent logs' } },
        },
      },
      '/api/v1/governance/limits': {
        get: {
          tags: ['AI Governance & Safety'],
          summary: 'List token usage quota limits (global, tenant, or per-user)',
          responses: { '200': { description: 'Token limit rules' } },
        },
        put: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: Configure daily, monthly, or per-request token limits',
          responses: { '200': { description: 'Saved token limit rule' } },
        },
      },
      '/api/v1/governance/guardrails': {
        get: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: List built-in and custom Guardrail rules',
          responses: { '200': { description: 'Guardrail rules' } },
        },
        post: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: Create a custom keyword or regex Guardrail rule (block, redact, warn)',
          responses: { '201': { description: 'Guardrail rule created' } },
        },
      },
      '/api/v1/governance/pii': {
        get: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: List built-in PII detectors and custom masking rules',
          responses: { '200': { description: 'PII masking rules' } },
        },
        post: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: Create a custom regex or keyword PII masking rule',
          responses: { '201': { description: 'PII masking rule created' } },
        },
      },
      '/api/v1/governance/kill-switch': {
        put: {
          tags: ['AI Governance & Safety'],
          summary: 'Admin-only: Toggle Global, Per-Provider, or Per-Model emergency Kill Switch (HTTP 503)',
          responses: { '200': { description: 'Updated kill switch state' } },
        },
      },
      '/api/v1/workflows': {
        get: {
          tags: ['n8n-Style Workflow Automation'],
          summary: 'List visual automation workflows and built-in blueprint templates',
          responses: { '200': { description: 'Workflows and templates' } },
        },
        post: {
          tags: ['n8n-Style Workflow Automation'],
          summary: 'Create a new multi-node visual workflow (from blank canvas or blueprint template)',
          responses: { '201': { description: 'Created workflow record' } },
        },
      },
      '/api/v1/workflows/{id}/execute': {
        post: {
          tags: ['n8n-Style Workflow Automation'],
          summary: 'Manually execute a workflow graph and return per-node I/O traces',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Workflow execution result with node runs' } },
        },
      },
      '/api/webhooks/{slug}': {
        post: {
          tags: ['n8n-Style Workflow Automation'],
          summary: 'Live host webhook trigger endpoint for active workflows (supports optional x-arahint-webhook-secret)',
          security: [],
          parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Workflow execution response payload' } },
        },
      },
      '/metrics': {
        get: {
          tags: ['Observability & Prometheus'],
          summary: 'Prometheus 0.0.4 text exposition scrape endpoint (HTTP, Node.js, LLM, Governance, Workflows, Data Sources, Audit)',
          security: [],
          responses: { '200': { description: 'text/plain; version=0.0.4 Prometheus metrics payload' } },
        },
      },
      '/api/v1/observability/audit-logs': {
        get: {
          tags: ['Observability & Audit Trail'],
          summary: 'Admin-only: Query comprehensive application audit logs with category, severity, outcome, and search filters',
          responses: { '200': { description: 'Paginated audit log entries and summary statistics' } },
        },
      },
      '/api/v1/datasources': {
        get: {
          tags: ['Read-Only Data Connectors & Intent Routing'],
          summary: 'List connected read-only Databases (SQLite, PostgreSQL, MySQL) and REST API connectors with discovered schemas',
          responses: { '200': { description: 'Masked read-only data source catalog' } },
        },
        post: {
          tags: ['Read-Only Data Connectors & Intent Routing'],
          summary: 'Admin-only: Register a strictly read-only Database or REST API data source',
          responses: { '201': { description: 'Created and introspected data source' } },
        },
      },
      '/api/v1/datasources/smart-query': {
        post: {
          tags: ['Read-Only Data Connectors & Intent Routing'],
          summary: 'Classify natural-language intent, select relevant read-only DB/API sources, execute safe queries, and return synthesized answer',
          responses: { '200': { description: 'Intent plan, read-only SQL/API traces, rows, and summary answer' } },
        },
      },
    },
  };
}
