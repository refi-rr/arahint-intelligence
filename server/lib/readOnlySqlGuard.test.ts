import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveSafeSqlitePath, validateReadOnlySql } from './readOnlySqlGuard.ts';

test('validateReadOnlySql permits safe SELECT and CTE queries and injects LIMIT cap', () => {
  const res = validateReadOnlySql(
    "SELECT region, SUM(net_revenue_idr) FROM sales_orders WHERE status != 'cancelled' GROUP BY region",
    100
  );
  assert.equal(res.allowed, true);
  assert.match(res.sanitizedSql, /LIMIT 100$/);

  const cte = validateReadOnlySql(
    'WITH weekly AS (SELECT * FROM sales_orders) SELECT COUNT(*) FROM weekly LIMIT 10'
  );
  assert.equal(cte.allowed, true);
  assert.equal(cte.sanitizedSql.includes('LIMIT 10'), true);
});

test('validateReadOnlySql blocks all DML, DDL, multi-statement, and comment-smuggled writes', () => {
  const attacks = [
    'DELETE FROM sales_orders',
    'UPDATE sales_orders SET net_revenue_idr = 0',
    'INSERT INTO sales_orders VALUES (1)',
    'DROP TABLE sales_orders',
    'ALTER TABLE sales_orders ADD COLUMN x INT',
    'TRUNCATE TABLE sales_orders',
    'SELECT * FROM sales_orders; DROP TABLE customers;',
    '/* harmless */ DELETE FROM customers',
    'WITH x AS (DELETE FROM sales_orders RETURNING *) SELECT * FROM x',
    'SELECT * INTO backup_orders FROM sales_orders',
    'SELECT * FROM sales_orders FOR UPDATE',
    'ATTACH DATABASE "/tmp/evil.db" AS evil',
    'PRAGMA journal_mode = DELETE',
  ];

  for (const sql of attacks) {
    const check = validateReadOnlySql(sql);
    assert.equal(check.allowed, false, `Expected SQL to be blocked: ${sql}`);
  }
});

test('validateReadOnlySql ignores forbidden words inside quoted string literals', () => {
  const res = validateReadOnlySql(
    "SELECT * FROM support_tickets WHERE category = 'DELETE request' AND status != 'DROP'"
  );
  assert.equal(res.allowed, true);
});

test('resolveSafeSqlitePath confines paths and blocks internal application auth DB', () => {
  const dataDir = path.resolve('/tmp/arahint-test-data');
  const appDb = path.resolve(dataDir, 'opendeck.sqlite');

  const ok = resolveSafeSqlitePath({
    rawPath: 'sample_business_analytics.sqlite',
    allowedBaseDirs: [dataDir],
    forbiddenFilePaths: [appDb],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.resolvedPath, path.resolve(dataDir, 'sample_business_analytics.sqlite'));

  const blockedInternal = resolveSafeSqlitePath({
    rawPath: 'opendeck.sqlite',
    allowedBaseDirs: [dataDir],
    forbiddenFilePaths: [appDb],
  });
  assert.equal(blockedInternal.ok, false);

  const blockedTraversal = resolveSafeSqlitePath({
    rawPath: '../../etc/passwd.sqlite',
    allowedBaseDirs: [dataDir],
    forbiddenFilePaths: [appDb],
  });
  assert.equal(blockedTraversal.ok, false);
});
