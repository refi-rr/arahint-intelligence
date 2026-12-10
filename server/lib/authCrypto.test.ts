import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generatePersonalAccessToken,
  hashPassword,
  hashPersonalAccessToken,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './authCrypto';

test('scrypt password hashing verifies valid passwords and rejects wrong ones', () => {
  const hash = hashPassword('SuperSecretPass123!');
  assert.ok(hash.includes(':'));
  assert.equal(verifyPassword('SuperSecretPass123!', hash), true);
  assert.equal(verifyPassword('WrongPassword!', hash), false);
});

test('HMAC-SHA256 session tokens verify cleanly and reject tampering', () => {
  const secret = 'test-signing-secret-key';
  const token = signSessionToken(
    { sub: 'user-1', email: 'admin@example.com', role: 'admin' },
    secret,
    3600
  );
  const decoded = verifySessionToken(token, secret);
  assert.ok(decoded);
  assert.equal(decoded?.sub, 'user-1');
  assert.equal(decoded?.role, 'admin');

  // Tamper signature
  assert.equal(verifySessionToken(`${token}x`, secret), null);
  // Wrong secret
  assert.equal(verifySessionToken(token, 'other-secret'), null);
});

test('Personal Access Token generation uses odk_ prefix and deterministic SHA-256 hash', () => {
  const pat = generatePersonalAccessToken();
  assert.ok(pat.plaintext.startsWith('odk_'));
  assert.equal(pat.prefix, pat.plaintext.slice(0, 12));
  assert.equal(hashPersonalAccessToken(pat.plaintext), pat.tokenHash);
});
