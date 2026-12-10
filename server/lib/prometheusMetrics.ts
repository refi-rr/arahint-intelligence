/**
 * Pure Prometheus Text Exposition Format (0.0.4) Engine & Runtime Telemetry Collectors.
 * Zero external dependencies — outputs scrape-ready Prometheus metrics for HTTP, Node.js,
 * LLM inference, Governance, Workflows, Data Sources, and Audit Trail events.
 */

export type PrometheusMetricType = 'counter' | 'gauge' | 'histogram';

export interface MetricSample {
  labels?: Record<string, string | number>;
  value: number;
}

export interface MetricFamily {
  name: string;
  help: string;
  type: PrometheusMetricType;
  samples: MetricSample[];
}

export interface HistogramBucketsSnapshot {
  buckets: Array<{ le: number | '+Inf'; count: number }>;
  sum: number;
  count: number;
}

export function escapePrometheusHelp(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
}

export function escapePrometheusLabelValue(value: string | number): string {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

export function formatLabels(labels?: Record<string, string | number>): string {
  if (!labels) return '';
  const entries = Object.entries(labels).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return '';
  const formatted = entries
    .map(([k, v]) => `${k.replace(/[^a-zA-Z0-9_]/g, '_')}="${escapePrometheusLabelValue(v)}"`)
    .join(',');
  return `{${formatted}}`;
}

export function formatMetricFamilies(families: MetricFamily[]): string {
  const lines: string[] = [];
  for (const fam of families) {
    lines.push(`# HELP ${fam.name} ${escapePrometheusHelp(fam.help)}`);
    lines.push(`# TYPE ${fam.name} ${fam.type}`);
    if (fam.samples.length === 0) {
      lines.push(`${fam.name} 0`);
    } else {
      for (const s of fam.samples) {
        const val = Number.isFinite(s.value) ? s.value : 0;
        lines.push(`${fam.name}${formatLabels(s.labels)} ${val}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

export function formatHistogramFamily(params: {
  name: string;
  help: string;
  snapshot: HistogramBucketsSnapshot;
  baseLabels?: Record<string, string | number>;
}): string {
  const lines: string[] = [
    `# HELP ${params.name} ${escapePrometheusHelp(params.help)}`,
    `# TYPE ${params.name} histogram`,
  ];
  for (const b of params.snapshot.buckets) {
    lines.push(
      `${params.name}_bucket${formatLabels({ ...(params.baseLabels || {}), le: b.le })} ${b.count}`
    );
  }
  lines.push(
    `${params.name}_sum${formatLabels(params.baseLabels)} ${Number(params.snapshot.sum.toFixed(6))}`
  );
  lines.push(`${params.name}_count${formatLabels(params.baseLabels)} ${params.snapshot.count}`);
  return `${lines.join('\n')}\n`;
}

/**
 * Normalizes raw URL paths to bounded-cardinality route labels for Prometheus
 * (prevents high-cardinality label explosion from UUIDs / IDs).
 */
export function normalizeHttpRouteLabel(rawPath: string): string {
  const clean = rawPath.split('?')[0] || '/';
  if (clean === '/metrics' || clean === '/api/health' || clean === '/api/openapi.json') {
    return clean;
  }
  if (!clean.startsWith('/api/')) {
    return '/static';
  }
  return clean
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/(?:wf|ds|usr|ten|tok|chat|col|doc|tool|skl|fn|gr|pii|exec)_[a-zA-Z0-9_-]+/g, '/:id')
    .replace(/\/[0-9]{2,}/g, '/:id')
    .replace(/(\/api\/webhooks\/)[^/]+/, '$1:slug');
}

const DEFAULT_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export class InMemoryHistogram {
  private readonly bounds: number[];
  private readonly bucketCounts: number[];
  private sum = 0;
  private count = 0;

  constructor(bounds: number[] = DEFAULT_DURATION_BUCKETS) {
    this.bounds = [...bounds].sort((a, b) => a - b);
    this.bucketCounts = new Array(this.bounds.length).fill(0);
  }

  observe(valueSeconds: number): void {
    if (!Number.isFinite(valueSeconds) || valueSeconds < 0) return;
    this.sum += valueSeconds;
    this.count += 1;
    for (let i = 0; i < this.bounds.length; i++) {
      if (valueSeconds <= this.bounds[i]) {
        this.bucketCounts[i] += 1;
      }
    }
  }

  snapshot(): HistogramBucketsSnapshot {
    const buckets: Array<{ le: number | '+Inf'; count: number }> = this.bounds.map((le, idx) => ({
      le,
      count: this.bucketCounts[idx],
    }));
    buckets.push({ le: '+Inf', count: this.count });
    return { buckets, sum: this.sum, count: this.count };
  }
}

export class RuntimeMetricsCollector {
  private httpInFlight = 0;
  private readonly httpRequests = new Map<string, { method: string; route: string; statusClass: string; count: number }>();
  private readonly httpDuration = new InMemoryHistogram();
  private readonly dataSourceQueries = new Map<string, { datasource: string; kind: string; status: string; count: number }>();
  private readonly dataSourceDuration = new InMemoryHistogram([0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 3, 8]);

  incInFlight(): void {
    this.httpInFlight += 1;
  }

  decInFlight(): void {
    this.httpInFlight = Math.max(0, this.httpInFlight - 1);
  }

  recordHttpRequest(method: string, rawPath: string, statusCode: number, durationMs: number): void {
    const m = method.toUpperCase();
    const route = normalizeHttpRouteLabel(rawPath);
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${m}|${route}|${statusClass}`;
    const existing = this.httpRequests.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      this.httpRequests.set(key, { method: m, route, statusClass, count: 1 });
    }
    this.httpDuration.observe(Math.max(0, durationMs) / 1000);
  }

  recordDataSourceQuery(datasource: string, kind: string, status: string, durationMs: number): void {
    const safeName = datasource.slice(0, 64);
    const key = `${safeName}|${kind}|${status}`;
    const existing = this.dataSourceQueries.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      this.dataSourceQueries.set(key, { datasource: safeName, kind, status, count: 1 });
    }
    this.dataSourceDuration.observe(Math.max(0, durationMs) / 1000);
  }

  getHttpInFlight(): number {
    return this.httpInFlight;
  }

  getHttpRequestSamples(): MetricSample[] {
    return Array.from(this.httpRequests.values()).map((r) => ({
      labels: { method: r.method, route: r.route, status_class: r.statusClass },
      value: r.count,
    }));
  }

  getHttpDurationSnapshot(): HistogramBucketsSnapshot {
    return this.httpDuration.snapshot();
  }

  getDataSourceQuerySamples(): MetricSample[] {
    return Array.from(this.dataSourceQueries.values()).map((r) => ({
      labels: { datasource: r.datasource, kind: r.kind, status: r.status },
      value: r.count,
    }));
  }

  getDataSourceDurationSnapshot(): HistogramBucketsSnapshot {
    return this.dataSourceDuration.snapshot();
  }
}

export const runtimeMetrics = new RuntimeMetricsCollector();
