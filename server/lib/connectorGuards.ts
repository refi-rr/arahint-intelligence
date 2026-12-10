/**
 * Pure, deterministic read-only security guardrails and n8n-style integration catalog
 * for multi-stack Data Connectors (MongoDB, Redis, ClickHouse, Elasticsearch, GraphQL,
 * Prometheus/PromQL, S3/MinIO Data Lake, PostgreSQL, MySQL, SQLite, and SaaS REST APIs).
 */

export type ExtendedDataSourceKind =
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

export interface ReadOnlyGuardResult {
  allowed: boolean;
  reason?: string;
  blockedToken?: string;
}

/**
 * Validates a MongoDB query descriptor to enforce strict Read-Only access.
 * Allowed operations: "find", "count", "aggregate" (without $out/$merge/$where/$function).
 */
export function validateReadOnlyMongoQuery(input: {
  collection: string;
  operation?: string;
  filter?: unknown;
  pipeline?: unknown;
  limit?: number;
}): ReadOnlyGuardResult & {
  collection: string;
  operation: 'find' | 'count' | 'aggregate';
  limit: number;
} {
  const collection = String(input.collection || '').trim();
  if (!collection || !/^[a-zA-Z0-9_.-]{1,120}$/.test(collection)) {
    return {
      allowed: false,
      collection,
      operation: 'find',
      limit: 50,
      reason: 'Invalid MongoDB collection name. Use alphanumeric, dot, hyphen, or underscore only.',
    };
  }
  if (collection.startsWith('system.')) {
    return {
      allowed: false,
      collection,
      operation: 'find',
      limit: 50,
      blockedToken: 'system.*',
      reason: 'Access to MongoDB internal system.* collections is blocked in read-only mode.',
    };
  }

  const rawOp = String(input.operation || 'find').trim().toLowerCase();
  if (!['find', 'count', 'aggregate'].includes(rawOp)) {
    return {
      allowed: false,
      collection,
      operation: 'find',
      limit: 50,
      blockedToken: rawOp,
      reason: `MongoDB write/admin operation "${rawOp}" is blocked. Only read-only find, count, and aggregate are permitted.`,
    };
  }

  const forbiddenOperators = ['$out', '$merge', '$where', '$function', '$accumulator'];
  const serialized = JSON.stringify({
    filter: input.filter ?? {},
    pipeline: input.pipeline ?? [],
  });

  for (const op of forbiddenOperators) {
    const escaped = op.replace('$', '\\$');
    if (new RegExp(`"${escaped}"\\s*:`, 'i').test(serialized)) {
      return {
        allowed: false,
        collection,
        operation: rawOp as 'find' | 'count' | 'aggregate',
        limit: 50,
        blockedToken: op,
        reason: `MongoDB operator "${op}" is blocked in strict read-only mode.`,
      };
    }
  }

  const limit = Math.min(Math.max(Number(input.limit || 50) || 50, 1), 200);
  return {
    allowed: true,
    collection,
    operation: rawOp as 'find' | 'count' | 'aggregate',
    limit,
  };
}

const REDIS_READONLY_ALLOWLIST = new Set([
  'GET',
  'MGET',
  'HGET',
  'HGETALL',
  'HKEYS',
  'HLEN',
  'LRANGE',
  'LLEN',
  'SMEMBERS',
  'SCARD',
  'ZRANGE',
  'ZREVRANGE',
  'ZCARD',
  'TTL',
  'PTTL',
  'TYPE',
  'EXISTS',
  'DBSIZE',
  'INFO',
  'PING',
  'SCAN',
]);

/**
 * Parses and validates a Redis command string against a strict read-only allowlist.
 * Blocks SET, DEL, FLUSHALL, EVAL, CONFIG, SHUTDOWN, etc.
 */
export function validateReadOnlyRedisCommand(rawCommand: string): ReadOnlyGuardResult & {
  command: string;
  args: string[];
} {
  const trimmed = String(rawCommand || '').trim();
  if (!trimmed) {
    return { allowed: false, command: '', args: [], reason: 'Redis command cannot be empty.' };
  }
  if (/[\r\n]/.test(trimmed)) {
    return {
      allowed: false,
      command: '',
      args: [],
      blockedToken: 'NEWLINE',
      reason: 'Multi-line / pipelined Redis commands are blocked in read-only mode.',
    };
  }

  // Tokenize respecting double/single quotes
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(trimmed)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  if (tokens.length === 0) {
    return { allowed: false, command: '', args: [], reason: 'Redis command cannot be empty.' };
  }

  const cmd = tokens[0].toUpperCase();
  const args = tokens.slice(1);

  if (!REDIS_READONLY_ALLOWLIST.has(cmd)) {
    return {
      allowed: false,
      command: cmd,
      args,
      blockedToken: cmd,
      reason: `Redis command "${cmd}" is blocked. Only read-only commands (${Array.from(REDIS_READONLY_ALLOWLIST).slice(0, 10).join(', ')}, etc.) are permitted.`,
    };
  }

  return { allowed: true, command: cmd, args };
}

/**
 * Validates a GraphQL document to ensure it contains ONLY read-only queries
 * and never contains mutations or subscriptions.
 */
export function validateReadOnlyGraphql(rawQuery: string): ReadOnlyGuardResult {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) {
    return { allowed: false, reason: 'GraphQL query cannot be empty.' };
  }

  // Strip block strings, normal strings, and # comments before checking keywords
  const stripped = trimmed
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/#[^\n]*/g, ' ')
    .trim();

  const forbiddenMatch = /\b(mutation|subscription)\b/i.exec(stripped);
  if (forbiddenMatch) {
    const kw = forbiddenMatch[1].toLowerCase();
    return {
      allowed: false,
      blockedToken: kw,
      reason: `GraphQL "${kw}" operations are blocked. Only read-only "query" operations are allowed.`,
    };
  }

  if (!/^(?:query\b|\{|fragment\b)/i.test(stripped)) {
    return {
      allowed: false,
      reason: 'GraphQL document must start with "query", "fragment", or "{".',
    };
  }

  return { allowed: true };
}

/**
 * Validates an Elasticsearch / OpenSearch endpoint path and optional JSON DSL body
 * to guarantee strict read-only search/count/index inspection.
 */
export function validateReadOnlyElasticsearchRequest(
  rawPath: string,
  body?: unknown
): ReadOnlyGuardResult & { normalizedPath: string } {
  const p = String(rawPath || '/_search').trim();
  const normalizedPath = p.startsWith('/') ? p : `/${p}`;

  if (normalizedPath.includes('..') || normalizedPath.includes('\\')) {
    return {
      allowed: false,
      normalizedPath,
      blockedToken: '..',
      reason: 'Path traversal is not permitted in Elasticsearch read-only queries.',
    };
  }

  const forbiddenPathPatterns = [
    /_bulk\b/i,
    /_delete_by_query\b/i,
    /_update_by_query\b/i,
    /_update\b/i,
    /_doc\b/i,
    /_reindex\b/i,
    /_forcemerge\b/i,
    /_close\b/i,
    /_open\b/i,
    /_settings\b/i,
    /_snapshot\b/i,
  ];
  for (const pat of forbiddenPathPatterns) {
    const match = pat.exec(normalizedPath);
    if (match) {
      return {
        allowed: false,
        normalizedPath,
        blockedToken: match[0],
        reason: `Elasticsearch write/admin endpoint "${match[0]}" is blocked. Only _search, _count, _mapping, and _cat/indices are allowed.`,
      };
    }
  }

  const allowedPathRegex =
    /^\/(?:_search|_count|_cat\/indices|_cluster\/health|[a-zA-Z0-9_.*,+-]+\/(?:_search|_count|_mapping))(?:[?][^#\s]*)?$/;
  if (!allowedPathRegex.test(normalizedPath)) {
    return {
      allowed: false,
      normalizedPath,
      reason:
        'Only read-only Elasticsearch paths (/_search, /<index>/_search, /_count, /_cat/indices, /_cluster/health) are allowed.',
    };
  }

  if (body && typeof body === 'object') {
    const serialized = JSON.stringify(body);
    if (/"script"\s*:/.test(serialized) || /"script_fields"\s*:/.test(serialized)) {
      return {
        allowed: false,
        normalizedPath,
        blockedToken: 'script',
        reason: 'Painless/inline Elasticsearch scripts are disabled in read-only mode.',
      };
    }
  }

  return { allowed: true, normalizedPath };
}

export interface IntegrationPresetDefinition {
  id: string;
  name: string;
  category:
    | 'Databases'
    | 'NoSQL & Cache'
    | 'Search & Observability'
    | 'Cloud & Data Lake'
    | 'SaaS & APIs';
  kind: ExtendedDataSourceKind;
  shortDesc: string;
  uriTemplate: string;
  authHeaderName: string;
  defaultTags: string[];
  defaultDescription: string;
  defaultEndpoints?: Array<{ path: string; description: string }>;
}

/**
 * Curated n8n-style Multi-Stack Integration Catalog presets so Admins can connect
 * correlated databases, NoSQL, observability, data lakes, and SaaS APIs in one click.
 */
export const INTEGRATION_PRESETS: IntegrationPresetDefinition[] = [
  // Databases
  {
    id: 'preset-postgres',
    name: 'PostgreSQL / Supabase / Neon',
    category: 'Databases',
    kind: 'postgres',
    shortDesc: 'Relational & TimescaleDB analytics inside READ ONLY transactions.',
    uriTemplate: 'postgresql://readonly_user:password@db.company.internal:5432/analytics',
    authHeaderName: '',
    defaultTags: ['postgres', 'revenue', 'orders', 'analytics', 'sql'],
    defaultDescription: 'Read-only PostgreSQL / Supabase replica for business reporting and revenue intelligence.',
  },
  {
    id: 'preset-mysql',
    name: 'MySQL / MariaDB / TiDB',
    category: 'Databases',
    kind: 'mysql',
    shortDesc: 'Transactional ERP & commerce replicas via START TRANSACTION READ ONLY.',
    uriTemplate: 'mysql://readonly_user:password@mysql.company.internal:3306/erp',
    authHeaderName: '',
    defaultTags: ['mysql', 'erp', 'inventory', 'orders', 'billing'],
    defaultDescription: 'Read-only MySQL / MariaDB database for order history, inventory, and invoices.',
  },
  {
    id: 'preset-clickhouse',
    name: 'ClickHouse OLAP',
    category: 'Databases',
    kind: 'clickhouse',
    shortDesc: 'High-speed columnar event & telemetry queries with readonly=1.',
    uriTemplate: 'https://clickhouse.company.internal:8443/?database=analytics',
    authHeaderName: 'X-ClickHouse-Key',
    defaultTags: ['clickhouse', 'olap', 'events', 'funnel', 'analytics'],
    defaultDescription: 'ClickHouse HTTP read-only analytics cluster for clickstream, revenue rollups, and event metrics.',
  },
  {
    id: 'preset-sqlite',
    name: 'SQLite / Local Host DB',
    category: 'Databases',
    kind: 'sqlite',
    shortDesc: 'Zero-latency host SQLite files opened with OS-level readOnly flag.',
    uriTemplate: 'sample_business_analytics.sqlite',
    authHeaderName: '',
    defaultTags: ['sqlite', 'local', 'analytics', 'reports'],
    defaultDescription: 'Host-local SQLite analytics file confined strictly inside DATA_DIR.',
  },

  // NoSQL & Cache
  {
    id: 'preset-mongodb',
    name: 'MongoDB / Atlas',
    category: 'NoSQL & Cache',
    kind: 'mongodb',
    shortDesc: 'Read-only find, count & aggregation pipelines ($out/$merge blocked).',
    uriTemplate: 'mongodb://readonly:password@mongo.company.internal:27017/app_prod',
    authHeaderName: '',
    defaultTags: ['mongodb', 'nosql', 'documents', 'profiles', 'catalog'],
    defaultDescription: 'MongoDB read-only document database for product catalogs, user profiles, and logs.',
  },
  {
    id: 'preset-redis',
    name: 'Redis / Valkey / Upstash',
    category: 'NoSQL & Cache',
    kind: 'redis',
    shortDesc: 'Read-only key, hash, list & sorted-set inspection (GET/HGETALL/SCAN).',
    uriTemplate: 'redis://:password@redis.company.internal:6379/0',
    authHeaderName: '',
    defaultTags: ['redis', 'cache', 'sessions', 'realtime', 'counters'],
    defaultDescription: 'Redis / Valkey read-only cache inspection for live counters, rate limits, and feature flags.',
  },

  // Search & Observability
  {
    id: 'preset-prometheus',
    name: 'Prometheus / VictoriaMetrics',
    category: 'Search & Observability',
    kind: 'prometheus',
    shortDesc: 'Live PromQL instant queries for SRE latency, CPU, error rates & LLM usage.',
    uriTemplate: 'internal://arahint-prometheus',
    authHeaderName: 'Authorization',
    defaultTags: ['prometheus', 'metrics', 'sre', 'latency', 'uptime', 'tokens', 'monitoring'],
    defaultDescription: 'Prometheus / VictoriaMetrics PromQL endpoint for real-time infrastructure, API, and AI observability.',
  },
  {
    id: 'preset-elasticsearch',
    name: 'Elasticsearch / OpenSearch',
    category: 'Search & Observability',
    kind: 'elasticsearch',
    shortDesc: 'Read-only _search, _count & _cat/indices across logs and full-text indices.',
    uriTemplate: 'https://es.company.internal:9200',
    authHeaderName: 'Authorization',
    defaultTags: ['elasticsearch', 'opensearch', 'logs', 'search', 'incidents'],
    defaultDescription: 'Elasticsearch / OpenSearch read-only log & document search cluster.',
  },

  // Cloud & Data Lake
  {
    id: 'preset-s3-datalake',
    name: 'AWS S3 / MinIO / Cloudflare R2',
    category: 'Cloud & Data Lake',
    kind: 's3_datalake',
    shortDesc: 'Read-only bucket listing & JSON/CSV/NDJSON object inspection.',
    uriTemplate: 's3://analytics-exports/reports/',
    authHeaderName: '',
    defaultTags: ['s3', 'minio', 'r2', 'datalake', 'exports', 'csv', 'json'],
    defaultDescription: 'S3-compatible object storage data lake (uses server S3/MinIO credentials in strict read-only mode).',
  },

  // SaaS & APIs
  {
    id: 'preset-graphql',
    name: 'GraphQL API (Hasura / Linear / Shopify)',
    category: 'SaaS & APIs',
    kind: 'graphql',
    shortDesc: 'Strict query-only GraphQL connector (mutations & subscriptions blocked).',
    uriTemplate: 'https://api.linear.app/graphql',
    authHeaderName: 'Authorization',
    defaultTags: ['graphql', 'linear', 'hasura', 'issues', 'roadmap'],
    defaultDescription: 'Read-only GraphQL API endpoint for structured entity querying.',
  },
  {
    id: 'preset-stripe',
    name: 'Stripe Billing & Revenue API',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET charges, subscriptions, MRR balance & invoices.',
    uriTemplate: 'https://api.stripe.com/v1',
    authHeaderName: 'Authorization',
    defaultTags: ['stripe', 'revenue', 'billing', 'subscriptions', 'invoices', 'payments'],
    defaultDescription: 'Stripe read-only REST API (use restricted rk_live_* read-only key).',
    defaultEndpoints: [
      { path: '/balance', description: 'Current available and pending Stripe revenue balance' },
      { path: '/invoices?limit=20', description: 'Recent customer invoices and payment status' },
      { path: '/subscriptions?status=active&limit=20', description: 'Active recurring subscriptions and MRR' },
    ],
  },
  {
    id: 'preset-github',
    name: 'GitHub Engineering & Releases',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET repositories, PRs, workflow runs & issues.',
    uriTemplate: 'https://api.github.com',
    authHeaderName: 'Authorization',
    defaultTags: ['github', 'engineering', 'issues', 'prs', 'deployments', 'releases'],
    defaultDescription: 'GitHub REST API for tracking repository issues, pull requests, and release velocity.',
    defaultEndpoints: [
      { path: '/user/repos?sort=updated&per_page=15', description: 'Recently updated repositories' },
      { path: '/issues?filter=assigned&state=open', description: 'Open issues assigned to team' },
    ],
  },
  {
    id: 'preset-notion',
    name: 'Notion Workspace & Databases',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET pages, knowledge docs & database metadata.',
    uriTemplate: 'https://api.notion.com/v1',
    authHeaderName: 'Authorization',
    defaultTags: ['notion', 'wiki', 'docs', 'roadmap', 'knowledge'],
    defaultDescription: 'Notion API read-only integration for company wikis and project trackers.',
    defaultEndpoints: [
      { path: '/users', description: 'Workspace members directory' },
      { path: '/pages', description: 'Retrieve structured Notion page properties' },
    ],
  },
  {
    id: 'preset-jira',
    name: 'Jira / Atlassian Service Desk',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET sprints, tickets, SLA queues & project status.',
    uriTemplate: 'https://your-domain.atlassian.net/rest/api/3',
    authHeaderName: 'Authorization',
    defaultTags: ['jira', 'tickets', 'support', 'sprint', 'sla', 'incidents'],
    defaultDescription: 'Jira REST API v3 read-only connector for sprint tracking and incident queues.',
    defaultEndpoints: [
      { path: '/search?jql=statusCategory!=Done&maxResults=25', description: 'Active open Jira tickets & incidents' },
      { path: '/project/search', description: 'List available Jira projects' },
    ],
  },
  {
    id: 'preset-hubspot',
    name: 'HubSpot CRM Pipeline',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET deals, contacts, companies & pipeline revenue.',
    uriTemplate: 'https://api.hubapi.com/crm/v3',
    authHeaderName: 'Authorization',
    defaultTags: ['hubspot', 'crm', 'deals', 'pipeline', 'customers', 'sales'],
    defaultDescription: 'HubSpot CRM read-only connector for sales pipeline, deals, and enterprise accounts.',
    defaultEndpoints: [
      { path: '/objects/deals?limit=25', description: 'Active sales deals and pipeline values' },
      { path: '/objects/companies?limit=25', description: 'CRM company directory' },
    ],
  },
  {
    id: 'preset-airtable',
    name: 'Airtable Operations Base',
    category: 'SaaS & APIs',
    kind: 'rest_api',
    shortDesc: 'Read-only GET operational tables, campaign sheets & trackers.',
    uriTemplate: 'https://api.airtable.com/v0/YOUR_BASE_ID',
    authHeaderName: 'Authorization',
    defaultTags: ['airtable', 'operations', 'sheets', 'campaigns', 'inventory'],
    defaultDescription: 'Airtable read-only REST connector for operations trackers and structured sheets.',
    defaultEndpoints: [
      { path: '/Tasks?maxRecords=30', description: 'Read rows from operational Tasks table' },
    ],
  },
];
