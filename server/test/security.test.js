const test = require('node:test');
const assert = require('node:assert/strict');

process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { hashToken, secretsEqual, encryptToken, decryptToken } = require('../src/security');

test('device token hashes are deterministic and do not expose the original token', () => {
  const token = 'a-secret-device-token';
  assert.equal(hashToken(token), hashToken(token));
  assert.notEqual(hashToken(token), token);
});

test('secret comparisons work for matching and different values', () => {
  assert.equal(secretsEqual('correct-code', 'correct-code'), true);
  assert.equal(secretsEqual('correct-code', 'wrong-code'), false);
});

test('Instagram token encryption round-trips and uses a fresh IV', () => {
  const token = 'IGQVJ-long-lived-token';
  const first = encryptToken(token);
  const second = encryptToken(token);
  assert.equal(decryptToken(first), token);
  assert.equal(decryptToken(second), token);
  assert.notEqual(first, second);
});

test('encrypted token tampering is rejected', () => {
  const encrypted = encryptToken('token-to-protect');
  const parts = encrypted.split('.');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.throws(() => decryptToken(parts.join('.')));
});
