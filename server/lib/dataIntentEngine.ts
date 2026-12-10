/**
 * Pure Multilingual (Indonesian + English) Data Intent Classifier & Multi-Source Query Planner.
 * Analyzes natural language business questions (e.g. "ehh berapa revenue saya minggu ini?"),
 * ranks connected read-only Databases & REST APIs, and synthesizes safe read-only query plans.
 */

export type DataIntentDomain =
  | 'revenue'
  | 'orders'
  | 'invoices'
  | 'customers'
  | 'support_tickets'
  | 'inventory'
  | 'observability'
  | 'general_analytics';

export type DataTimeframe =
  | 'today'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_30_days'
  | 'all_time';

export interface DataIntentClassification {
  language: 'id' | 'en';
  domain: DataIntentDomain;
  timeframe: DataTimeframe;
  timeframeLabel: string;
  aggregation: 'sum' | 'count' | 'list' | 'breakdown';
  keywords: string[];
  confidence: number;
  reasoning: string;
}

export type AnyDataSourceKind =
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

export interface DataSourceCatalogEntry {
  id: string;
  name: string;
  kind: AnyDataSourceKind;
  description: string;
  tags: string[];
  schemaSummary: string;
  tables: Array<{ name: string; columns: string[] }>;
  endpoints: Array<{ path: string; description: string }>;
  enabled: boolean;
}

export interface RankedDataSourceMatch {
  source: DataSourceCatalogEntry;
  score: number;
  matchedSignals: string[];
}

export interface PlannedSourceStep {
  sourceId: string;
  sourceName: string;
  kind: AnyDataSourceKind;
  rationale: string;
  sql?: string;
  endpointPath?: string;
  queryParams?: Record<string, string>;
  promql?: string;
}

const DOMAIN_PATTERNS: Array<{ domain: DataIntentDomain; patterns: RegExp[]; keywords: string[] }> = [
  {
    domain: 'revenue',
    patterns: [
      /\b(revenue|omzet|omset|pendapatan|penjualan|sales|income|pemasukan|gross|net revenue|gmv|arr|mrr)\b/i,
    ],
    keywords: ['revenue', 'sales', 'orders', 'net_revenue_idr', 'gross_amount_idr', 'mrr'],
  },
  {
    domain: 'invoices',
    patterns: [/\b(invoice|tagihan|faktur|piutang|unpaid|overdue|belum lunas|pembayaran|bayar)\b/i],
    keywords: ['invoices', 'payment_status', 'amount_idr', 'overdue', 'unpaid'],
  },
  {
    domain: 'customers',
    patterns: [/\b(customer|pelanggan|client|klien|akun|enterprise|segment|churn|top buyer)\b/i],
    keywords: ['customers', 'company_name', 'segment', 'mrr_idr'],
  },
  {
    domain: 'support_tickets',
    patterns: [/\b(ticket|tiket|support|komplain|keluhan|incident|sla|urgent|p0|eskalasi)\b/i],
    keywords: ['support_tickets', 'priority', 'resolution_minutes', 'status'],
  },
  {
    domain: 'orders',
    patterns: [/\b(order|pesanan|transaksi|transaction|checkout|pembelian|jumlah order)\b/i],
    keywords: ['sales_orders', 'order_id', 'order_date', 'channel'],
  },
  {
    domain: 'inventory',
    patterns: [/\b(stock|stok|inventory|gudang|warehouse|produk|sku)\b/i],
    keywords: ['inventory', 'stock', 'product_category'],
  },
  {
    domain: 'observability',
    patterns: [
      /\b(prometheus|promql|metrics|metrik|latency|latensi|uptime|memory|memori|cpu|http request|error rate|token usage|monitoring|sre)\b/i,
    ],
    keywords: ['prometheus', 'metrics', 'observability', 'monitoring', 'sre'],
  },
];

export function classifyDataIntent(rawQuestion: string): DataIntentClassification {
  const q = String(rawQuestion || '').trim();
  const lower = q.toLowerCase();

  // Detect Indonesian vs English
  const isIndonesian =
    /\b(berapa|minggu ini|bulan ini|hari ini|kemarin|saya|kita|pendapatan|omzet|omset|penjualan|pelanggan|tagihan|tiket|pesanan|belum lunas|tertinggi|rata-rata|ehh|coba|cek|lihat)\b/i.test(
      lower
    );
  const language: 'id' | 'en' = isIndonesian ? 'id' : 'en';

  // Detect domain
  let domain: DataIntentDomain = 'general_analytics';
  let matchedKeywords: string[] = [];
  for (const entry of DOMAIN_PATTERNS) {
    if (entry.patterns.some((rx) => rx.test(lower))) {
      domain = entry.domain;
      matchedKeywords = entry.keywords;
      break;
    }
  }

  // Detect timeframe
  let timeframe: DataTimeframe = 'all_time';
  let timeframeLabel = language === 'id' ? 'Seluruh Periode' : 'All Time';
  if (/\b(hari ini|today)\b/i.test(lower)) {
    timeframe = 'today';
    timeframeLabel = language === 'id' ? 'Hari Ini' : 'Today';
  } else if (/\b(minggu lalu|pekan lalu|last week)\b/i.test(lower)) {
    timeframe = 'last_week';
    timeframeLabel = language === 'id' ? 'Minggu Lalu' : 'Last Week';
  } else if (/\b(minggu ini|pekan ini|this week|7 hari|7 days|seminggu)\b/i.test(lower)) {
    timeframe = 'this_week';
    timeframeLabel = language === 'id' ? 'Minggu Ini (7 Hari Terakhir)' : 'This Week (Last 7 Days)';
  } else if (/\b(bulan ini|this month)\b/i.test(lower)) {
    timeframe = 'this_month';
    timeframeLabel = language === 'id' ? 'Bulan Ini' : 'This Month';
  } else if (/\b(30 hari|30 days|sebulan terakhir|last 30)\b/i.test(lower)) {
    timeframe = 'last_30_days';
    timeframeLabel = language === 'id' ? '30 Hari Terakhir' : 'Last 30 Days';
  }

  // Detect aggregation style
  let aggregation: 'sum' | 'count' | 'list' | 'breakdown' = 'summary' as 'sum';
  if (/\b(breakdown|per region|per channel|per kategori|by region|by channel|terbesar|top)\b/i.test(lower)) {
    aggregation = 'breakdown';
  } else if (/\b(berapa banyak|jumlah|count|how many)\b/i.test(lower)) {
    aggregation = 'count';
  } else if (/\b(daftar|list|tampilkan|show all|detail)\b/i.test(lower)) {
    aggregation = 'list';
  } else {
    aggregation = 'sum';
  }

  const tokens = Array.from(
    new Set([
      ...matchedKeywords,
      ...lower
        .replace(/[^a-z0-9_\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3),
    ])
  ).slice(0, 14);

  const confidence = domain === 'general_analytics' ? 0.68 : 0.94;
  const reasoning =
    language === 'id'
      ? `Intent terdeteksi: metrik "${domain}" dengan rentang waktu "${timeframeLabel}" (agregasi: ${aggregation}).`
      : `Detected intent: "${domain}" metrics for timeframe "${timeframeLabel}" (aggregation: ${aggregation}).`;

  return {
    language,
    domain,
    timeframe,
    timeframeLabel,
    aggregation,
    keywords: tokens,
    confidence,
    reasoning,
  };
}

export function rankDataSourcesForIntent(
  intent: DataIntentClassification,
  sources: DataSourceCatalogEntry[]
): RankedDataSourceMatch[] {
  const enabledSources = sources.filter((s) => s.enabled);
  const scored: RankedDataSourceMatch[] = enabledSources.map((source) => {
    const haystack = [
      source.name,
      source.description,
      source.tags.join(' '),
      source.schemaSummary,
      source.tables.map((t) => `${t.name} ${t.columns.join(' ')}`).join(' '),
      source.endpoints.map((e) => `${e.path} ${e.description}`).join(' '),
    ]
      .join(' ')
      .toLowerCase();

    let score = 0;
    const matchedSignals: string[] = [];

    for (const kw of intent.keywords) {
      if (haystack.includes(kw.toLowerCase())) {
        score += 2;
        if (!matchedSignals.includes(kw)) matchedSignals.push(kw);
      }
    }

    // Domain-specific schema boosts
    const tableNames = source.tables.map((t) => t.name.toLowerCase());
    if (intent.domain === 'revenue' && tableNames.some((t) => /sales|order|revenue|invoice/.test(t))) {
      score += 6;
      matchedSignals.push('schema:sales_orders');
    }
    if (intent.domain === 'invoices' && tableNames.some((t) => /invoice|billing|payment/.test(t))) {
      score += 6;
      matchedSignals.push('schema:invoices');
    }
    if (intent.domain === 'customers' && tableNames.some((t) => /customer|client|account/.test(t))) {
      score += 6;
      matchedSignals.push('schema:customers');
    }
    if (intent.domain === 'support_tickets' && tableNames.some((t) => /ticket|support|incident/.test(t))) {
      score += 6;
      matchedSignals.push('schema:support_tickets');
    }
    if (intent.domain === 'observability' && source.kind === 'prometheus') {
      score += 10;
      matchedSignals.push('prometheus:live_metrics');
    }
    if (source.kind === 'rest_api' && source.endpoints.some((e) => haystack.includes(intent.domain.split('_')[0]))) {
      score += 4;
      matchedSignals.push('api:endpoint_match');
    }

    return { source, score, matchedSignals: matchedSignals.slice(0, 6) };
  });

  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
}

function getDateFilterSql(
  kind: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse',
  column: string,
  timeframe: DataTimeframe
): string {
  if (timeframe === 'all_time') return '1=1';

  if (kind === 'clickhouse') {
    switch (timeframe) {
      case 'today':
        return `toDate(${column}) >= today()`;
      case 'this_week':
        return `toDate(${column}) >= today() - 6`;
      case 'last_week':
        return `toDate(${column}) >= today() - 13 AND toDate(${column}) < today() - 6`;
      case 'this_month':
        return `toStartOfMonth(toDate(${column})) = toStartOfMonth(today())`;
      case 'last_30_days':
        return `toDate(${column}) >= today() - 30`;
    }
  }

  if (kind === 'sqlite') {
    switch (timeframe) {
      case 'today':
        return `date(${column}) >= date('now', 'localtime')`;
      case 'this_week':
        return `date(${column}) >= date('now', '-6 days')`;
      case 'last_week':
        return `date(${column}) >= date('now', '-13 days') AND date(${column}) < date('now', '-6 days')`;
      case 'this_month':
        return `strftime('%Y-%m', ${column}) = strftime('%Y-%m', 'now')`;
      case 'last_30_days':
        return `date(${column}) >= date('now', '-30 days')`;
    }
  }

  if (kind === 'postgres') {
    switch (timeframe) {
      case 'today':
        return `${column}::date >= CURRENT_DATE`;
      case 'this_week':
        return `${column}::date >= CURRENT_DATE - INTERVAL '6 days'`;
      case 'last_week':
        return `${column}::date >= CURRENT_DATE - INTERVAL '13 days' AND ${column}::date < CURRENT_DATE - INTERVAL '6 days'`;
      case 'this_month':
        return `date_trunc('month', ${column}) = date_trunc('month', CURRENT_DATE)`;
      case 'last_30_days':
        return `${column}::date >= CURRENT_DATE - INTERVAL '30 days'`;
    }
  }

  // MySQL
  switch (timeframe) {
    case 'today':
      return `DATE(${column}) >= CURDATE()`;
    case 'this_week':
      return `DATE(${column}) >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)`;
    case 'last_week':
      return `DATE(${column}) >= DATE_SUB(CURDATE(), INTERVAL 13 DAY) AND DATE(${column}) < DATE_SUB(CURDATE(), INTERVAL 6 DAY)`;
    case 'this_month':
      return `YEAR(${column}) = YEAR(CURDATE()) AND MONTH(${column}) = MONTH(CURDATE())`;
    case 'last_30_days':
      return `DATE(${column}) >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`;
  }
}

/**
 * Generates concrete, strictly read-only execution steps across the highest-ranked
 * database and REST API data sources for a classified intent.
 */
export function buildReadOnlyQueryPlan(
  intent: DataIntentClassification,
  rankedSources: RankedDataSourceMatch[]
): PlannedSourceStep[] {
  const steps: PlannedSourceStep[] = [];
  const selected = rankedSources.slice(0, 2);

  for (const match of selected) {
    const src = match.source;

    if (src.kind === 'rest_api') {
      const matchedEp =
        src.endpoints.find((ep) => {
          const text = `${ep.path} ${ep.description}`.toLowerCase();
          return intent.keywords.some((kw) => text.includes(kw.toLowerCase()));
        }) || src.endpoints[0];

      if (matchedEp) {
        steps.push({
          sourceId: src.id,
          sourceName: src.name,
          kind: 'rest_api',
          rationale: `Query live REST API endpoint "${matchedEp.path}" for ${intent.domain} (${intent.timeframeLabel}).`,
          endpointPath: matchedEp.path,
          queryParams: {
            period: intent.timeframe,
            domain: intent.domain,
          },
        });
      }
      continue;
    }

    if (src.kind === 'prometheus') {
      const promql =
        intent.keywords.some((k) => /http|request|status|error/.test(k))
          ? 'arahint_http_requests_total'
          : intent.keywords.some((k) => /token|llm|cost/.test(k))
            ? 'arahint_llm_tokens_total'
            : intent.keywords.some((k) => /memory|memori|cpu|uptime/.test(k))
              ? 'arahint_process_uptime_seconds'
              : 'arahint_http_requests_total';
      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: 'prometheus',
        rationale: `Query live Prometheus metrics (${promql}) for ${intent.domain}.`,
        promql,
      });
      continue;
    }

    if (
      src.kind !== 'sqlite' &&
      src.kind !== 'postgres' &&
      src.kind !== 'mysql' &&
      src.kind !== 'clickhouse'
    ) {
      continue;
    }

    // Relational / OLAP DB source (SQLite / Postgres / MySQL / ClickHouse)
    const tableMap = new Map(src.tables.map((t) => [t.name.toLowerCase(), t]));
    const salesTable =
      tableMap.get('sales_orders') ||
      src.tables.find((t) => /sales|order|revenue|transaction/i.test(t.name));
    const invoiceTable =
      tableMap.get('invoices') || src.tables.find((t) => /invoice|billing/i.test(t.name));
    const customerTable =
      tableMap.get('customers') || src.tables.find((t) => /customer|client/i.test(t.name));
    const ticketTable =
      tableMap.get('support_tickets') || src.tables.find((t) => /ticket|support/i.test(t.name));

    if ((intent.domain === 'revenue' || intent.domain === 'orders') && salesTable) {
      const cols = salesTable.columns.map((c) => c.toLowerCase());
      const dateCol = cols.find((c) => /date|created_at|ordered_at/.test(c)) || 'order_date';
      const revCol =
        cols.find((c) => /net_revenue/.test(c)) ||
        cols.find((c) => /revenue/.test(c)) ||
        cols.find((c) => /amount|total/.test(c)) ||
        'net_revenue_idr';
      const statusCol = cols.find((c) => c === 'status');
      const regionCol = cols.find((c) => /region|channel|category/.test(c));
      const dateWhere = getDateFilterSql(src.kind, dateCol, intent.timeframe);
      const statusFilter = statusCol ? ` AND ${statusCol} != 'cancelled'` : '';

      const sql =
        intent.aggregation === 'breakdown' && regionCol
          ? `SELECT ${regionCol}, COUNT(*) AS total_orders, COALESCE(SUM(${revCol}), 0) AS total_revenue FROM ${salesTable.name} WHERE ${dateWhere}${statusFilter} GROUP BY ${regionCol} ORDER BY total_revenue DESC LIMIT 50`
          : `SELECT COUNT(*) AS total_orders, COALESCE(SUM(${revCol}), 0) AS total_revenue, ROUND(COALESCE(AVG(${revCol}), 0), 0) AS avg_order_value, MIN(${dateCol}) AS period_start, MAX(${dateCol}) AS period_end FROM ${salesTable.name} WHERE ${dateWhere}${statusFilter}`;

      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: src.kind,
        rationale: `Aggregate ${intent.domain} from table "${salesTable.name}" (${intent.timeframeLabel}).`,
        sql,
      });
    } else if (intent.domain === 'invoices' && invoiceTable) {
      const sql = `SELECT payment_status, COUNT(*) AS invoice_count, COALESCE(SUM(amount_idr), 0) AS total_amount_idr FROM ${invoiceTable.name} GROUP BY payment_status ORDER BY total_amount_idr DESC LIMIT 50`;
      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: src.kind,
        rationale: `Summarize invoice status and outstanding receivables from "${invoiceTable.name}".`,
        sql,
      });
    } else if (intent.domain === 'customers' && customerTable) {
      const sql = `SELECT company_name, segment, city, mrr_idr, status FROM ${customerTable.name} ORDER BY mrr_idr DESC LIMIT 20`;
      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: src.kind,
        rationale: `Fetch top customer accounts and MRR from "${customerTable.name}".`,
        sql,
      });
    } else if (intent.domain === 'support_tickets' && ticketTable) {
      const sql = `SELECT priority, status, COUNT(*) AS ticket_count, ROUND(AVG(resolution_minutes), 1) AS avg_resolution_min FROM ${ticketTable.name} GROUP BY priority, status ORDER BY ticket_count DESC LIMIT 50`;
      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: src.kind,
        rationale: `Analyze support ticket volume and SLA resolution time from "${ticketTable.name}".`,
        sql,
      });
    } else if (src.tables[0]) {
      const fallbackTable = src.tables[0];
      steps.push({
        sourceId: src.id,
        sourceName: src.name,
        kind: src.kind,
        rationale: `Inspect latest rows from "${fallbackTable.name}" for general analytics.`,
        sql: `SELECT * FROM ${fallbackTable.name} LIMIT 25`,
      });
    }
  }

  return steps;
}

export function formatIdr(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount);
}
