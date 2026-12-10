import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMathExpression,
  formatAndValidateJson,
  isPrivateOrBlockedHost,
  validateSafeExternalUrl,
} from './toolEngine';

test('evaluateMathExpression evaluates arithmetic, precedence, and math functions safely', () => {
  assert.equal(evaluateMathExpression('2 + 3 * 4'), 14);
  assert.equal(evaluateMathExpression('(2 + 3) * 4'), 20);
  assert.equal(evaluateMathExpression('2 ^ 8 + sqrt(144)'), 268);
  assert.equal(evaluateMathExpression('max(10, 42, 7) - abs(-2)'), 40);
  assert.throws(() => evaluateMathExpression('1 / 0'), /Division by zero/);
  assert.throws(() => evaluateMathExpression('process.exit(1)'), /Unknown identifier|Unexpected/);
});

test('formatAndValidateJson validates and extracts keys', () => {
  const valid = formatAndValidateJson('{"provider":"gemini","rag":true}');
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.topLevelKeys, ['provider', 'rag']);

  const invalid = formatAndValidateJson('{bad json}');
  assert.equal(invalid.valid, false);
  assert.ok(invalid.error);
});

test('validateSafeExternalUrl blocks SSRF targets and unsafe schemes', () => {
  assert.equal(isPrivateOrBlockedHost('127.0.0.1'), true);
  assert.equal(isPrivateOrBlockedHost('169.254.169.254'), true);
  assert.equal(isPrivateOrBlockedHost('10.0.0.5'), true);
  assert.equal(isPrivateOrBlockedHost('192.168.1.10'), true);
  assert.equal(isPrivateOrBlockedHost('172.16.0.1'), true);
  assert.equal(isPrivateOrBlockedHost('api.openai.com'), false);

  assert.throws(() => validateSafeExternalUrl('http://169.254.169.254/latest/meta-data'), /metadata|blocked/i);
  assert.throws(() => validateSafeExternalUrl('http://127.0.0.1:8080/admin'), /Private|loopback/i);
  assert.throws(() => validateSafeExternalUrl('file:///etc/passwd'), /Disallowed URL protocol/i);
  assert.throws(() => validateSafeExternalUrl('javascript:alert(1)'), /Disallowed URL protocol/i);

  const ok = validateSafeExternalUrl('https://api.openai.com/v1', { requireHttps: true });
  assert.equal(ok.hostname, 'api.openai.com');

  const ollamaLocal = validateSafeExternalUrl('http://127.0.0.1:11434', {
    allowLocalhostForOllama: true,
  });
  assert.equal(ollamaLocal.port, '11434');
});
