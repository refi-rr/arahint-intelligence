import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTEGRATION_PRESETS,
  validateReadOnlyElasticsearchRequest,
  validateReadOnlyGraphql,
  validateReadOnlyMongoQuery,
  validateReadOnlyRedisCommand,
} from './connectorGuards';

test('validateReadOnlyMongoQuery allows safe find/count/aggregate and blocks write operators', () => {
  const okFind = validateReadOnlyMongoQuery({
    collection: 'sales_orders',
    operation: 'find',
    filter: { status: 'completed' },
    limit: 25,
  });
  assert.equal(okFind.allowed, true);
  assert.equal(okFind.operation, 'find');
  assert.equal(okFind.limit, 25);

  const blockedOp = validateReadOnlyMongoQuery({
    collection: 'sales_orders',
    operation: 'deleteMany',
  });
  assert.equal(blockedOp.allowed, false);
  assert.equal(blockedOp.blockedToken, 'deletemany');

  const blockedMerge = validateReadOnlyMongoQuery({
    collection: 'sales_orders',
    operation: 'aggregate',
    pipeline: [{ $match: { status: 'paid' } }, { $merge: 'evil_copy' }],
  });
  assert.equal(blockedMerge.allowed, false);
  assert.equal(blockedMerge.blockedToken, '$merge');

  const blockedSystem = validateReadOnlyMongoQuery({
    collection: 'system.users',
    operation: 'find',
  });
  assert.equal(blockedSystem.allowed, false);
});

test('validateReadOnlyRedisCommand allows safe read commands and blocks mutations/scripting', () => {
  const okGet = validateReadOnlyRedisCommand('GET "user:session:count"');
  assert.equal(okGet.allowed, true);
  assert.equal(okGet.command, 'GET');
  assert.deepEqual(okGet.args, ['user:session:count']);

  const okScan = validateReadOnlyRedisCommand('SCAN 0 MATCH revenue:* COUNT 20');
  assert.equal(okScan.allowed, true);
  assert.equal(okScan.command, 'SCAN');

  for (const bad of ['SET foo bar', 'DEL user:1', 'FLUSHALL', 'EVAL "return 1" 0', 'CONFIG GET *']) {
    const res = validateReadOnlyRedisCommand(bad);
    assert.equal(res.allowed, false, `Expected "${bad}" to be blocked`);
  }

  const multiline = validateReadOnlyRedisCommand('GET a\nFLUSHDB');
  assert.equal(multiline.allowed, false);
});

test('validateReadOnlyGraphql allows queries and blocks mutations/subscriptions even with string literals', () => {
  const okQuery = validateReadOnlyGraphql('query WeeklyRevenue { orders(filter: "no mutation") { id total } }');
  assert.equal(okQuery.allowed, true);

  const okAnon = validateReadOnlyGraphql('{ viewer { id email } }');
  assert.equal(okAnon.allowed, true);

  const badMutation = validateReadOnlyGraphql('mutation DropOrder { deleteOrder(id: "1") { ok } }');
  assert.equal(badMutation.allowed, false);
  assert.equal(badMutation.blockedToken, 'mutation');

  const badSub = validateReadOnlyGraphql('subscription OnOrder { orderAdded { id } }');
  assert.equal(badSub.allowed, false);
  assert.equal(badSub.blockedToken, 'subscription');
});

test('validateReadOnlyElasticsearchRequest allows search/count/cat and blocks bulk/delete/scripts', () => {
  const okSearch = validateReadOnlyElasticsearchRequest('/orders-*/_search', {
    query: { match: { status: 'completed' } },
  });
  assert.equal(okSearch.allowed, true);

  const okCat = validateReadOnlyElasticsearchRequest('_cat/indices?format=json');
  assert.equal(okCat.allowed, true);
  assert.equal(okCat.normalizedPath, '/_cat/indices?format=json');

  const badDelete = validateReadOnlyElasticsearchRequest('/orders/_delete_by_query');
  assert.equal(badDelete.allowed, false);

  const badBulk = validateReadOnlyElasticsearchRequest('/_bulk');
  assert.equal(badBulk.allowed, false);

  const badScript = validateReadOnlyElasticsearchRequest('/_search', {
    query: { script: { script: '1==1' } },
  });
  assert.equal(badScript.allowed, false);
});

test('INTEGRATION_PRESETS covers multi-stack categories cleanly', () => {
  assert.ok(INTEGRATION_PRESETS.length >= 14);
  const kinds = new Set(INTEGRATION_PRESETS.map((p) => p.kind));
  assert.ok(kinds.has('postgres'));
  assert.ok(kinds.has('mongodb'));
  assert.ok(kinds.has('redis'));
  assert.ok(kinds.has('clickhouse'));
  assert.ok(kinds.has('prometheus'));
  assert.ok(kinds.has('elasticsearch'));
  assert.ok(kinds.has('graphql'));
  assert.ok(kinds.has('s3_datalake'));
  assert.ok(kinds.has('rest_api'));
});
