import assert from 'node:assert/strict';
import test from 'node:test';
import {
  InMemoryHistogram,
  RuntimeMetricsCollector,
  formatHistogramFamily,
  formatMetricFamilies,
  normalizeHttpRouteLabel,
} from './prometheusMetrics.ts';

test('formatMetricFamilies outputs valid Prometheus 0.0.4 text with escaped labels', () => {
  const out = formatMetricFamilies([
    {
      name: 'arahint_http_requests_total',
      help: 'Total HTTP requests processed',
      type: 'counter',
      samples: [
        { labels: { method: 'GET', route: '/api/health', status_class: '2xx' }, value: 42 },
        { labels: { method: 'POST', route: '/api/chats', status_class: '2xx' }, value: 7 },
      ],
    },
  ]);

  assert.match(out, /^# HELP arahint_http_requests_total Total HTTP requests processed/m);
  assert.match(out, /^# TYPE arahint_http_requests_total counter/m);
  assert.match(
    out,
    /arahint_http_requests_total\{method="GET",route="\/api\/health",status_class="2xx"\} 42/
  );
});

test('InMemoryHistogram and formatHistogramFamily produce monotonic buckets', () => {
  const h = new InMemoryHistogram([0.05, 0.25, 1]);
  h.observe(0.02);
  h.observe(0.18);
  h.observe(2.4);

  const text = formatHistogramFamily({
    name: 'arahint_http_request_duration_seconds',
    help: 'HTTP latency seconds',
    snapshot: h.snapshot(),
  });

  assert.match(text, /arahint_http_request_duration_seconds_bucket\{le="0.05"\} 1/);
  assert.match(text, /arahint_http_request_duration_seconds_bucket\{le="0.25"\} 2/);
  assert.match(text, /arahint_http_request_duration_seconds_bucket\{le="1"\} 2/);
  assert.match(text, /arahint_http_request_duration_seconds_bucket\{le="\+Inf"\} 3/);
  assert.match(text, /arahint_http_request_duration_seconds_count 3/);
});

test('normalizeHttpRouteLabel collapses dynamic IDs to prevent cardinality explosion', () => {
  assert.equal(normalizeHttpRouteLabel('/api/chats/123e4567-e89b-12d3-a456-426614174000'), '/api/chats/:id');
  assert.equal(normalizeHttpRouteLabel('/api/workflows/wf_abc123/execute'), '/api/workflows/:id/execute');
  assert.equal(normalizeHttpRouteLabel('/api/webhooks/support-triage-123'), '/api/webhooks/:slug');
  assert.equal(normalizeHttpRouteLabel('/assets/index.js'), '/static');

  const collector = new RuntimeMetricsCollector();
  collector.recordHttpRequest('get', '/api/health', 200, 12);
  collector.recordDataSourceQuery('Sales DB', 'sqlite', 'ok', 45);
  assert.equal(collector.getHttpRequestSamples().length, 1);
  assert.equal(collector.getDataSourceQuerySamples().length, 1);
});
