import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReadOnlyQueryPlan,
  classifyDataIntent,
  rankDataSourcesForIntent,
  type DataSourceCatalogEntry,
} from './dataIntentEngine.ts';
import { validateReadOnlySql } from './readOnlySqlGuard.ts';

const MOCK_SOURCES: DataSourceCatalogEntry[] = [
  {
    id: 'ds_sales',
    name: 'Sales & Finance Analytics DB',
    kind: 'sqlite',
    description: 'Read-only commerce orders, revenue, invoices, and customer MRR',
    tags: ['revenue', 'sales', 'orders', 'invoices', 'customers'],
    schemaSummary: 'sales_orders(order_id, order_date, net_revenue_idr, region, status); invoices(invoice_id, amount_idr, payment_status)',
    tables: [
      { name: 'sales_orders', columns: ['order_id', 'order_date', 'customer_name', 'region', 'net_revenue_idr', 'status'] },
      { name: 'invoices', columns: ['invoice_id', 'order_id', 'amount_idr', 'payment_status'] },
      { name: 'customers', columns: ['customer_id', 'company_name', 'segment', 'city', 'mrr_idr', 'status'] },
    ],
    endpoints: [],
    enabled: true,
  },
  {
    id: 'ds_erp_api',
    name: 'Commerce Operations REST API',
    kind: 'rest_api',
    description: 'Live read-only revenue KPI and channel summary endpoint',
    tags: ['revenue', 'kpi', 'api', 'realtime'],
    schemaSummary: 'GET /revenue-summary, GET /channel-breakdown',
    tables: [],
    endpoints: [
      { path: '/revenue-summary', description: 'Weekly and monthly revenue summary' },
      { path: '/channel-breakdown', description: 'Sales breakdown by channel' },
    ],
    enabled: true,
  },
];

test('classifyDataIntent detects Indonesian weekly revenue question accurately', () => {
  const intent = classifyDataIntent('ehh berapa revenue saya minggu ini?');
  assert.equal(intent.language, 'id');
  assert.equal(intent.domain, 'revenue');
  assert.equal(intent.timeframe, 'this_week');
  assert.ok(intent.confidence >= 0.9);
});

test('rankDataSourcesForIntent and buildReadOnlyQueryPlan select both DB and API with valid read-only SQL', () => {
  const intent = classifyDataIntent('ehh berapa revenue saya minggu ini?');
  const ranked = rankDataSourcesForIntent(intent, MOCK_SOURCES);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].source.id, 'ds_sales');

  const plan = buildReadOnlyQueryPlan(intent, ranked);
  assert.equal(plan.length, 2);
  assert.equal(plan[0].kind, 'sqlite');
  assert.ok(plan[0].sql);

  const guardCheck = validateReadOnlySql(plan[0].sql!);
  assert.equal(guardCheck.allowed, true);
  assert.equal(plan[1].kind, 'rest_api');
  assert.equal(plan[1].endpointPath, '/revenue-summary');
});
