import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encrypt, decrypt, loadKey } from '../src/db/crypto.js';

const KEY_B64 = crypto.randomBytes(32).toString('base64');
const KEY_HEX = crypto.randomBytes(32).toString('hex');

test('crypto: loadKey accepts base64 and hex 32-byte keys', () => {
  assert.equal(loadKey(KEY_B64).length, 32);
  assert.equal(loadKey(KEY_HEX).length, 32);
});

test('crypto: loadKey rejects wrong-length keys', () => {
  assert.throws(() => loadKey('too-short'));
  assert.throws(() => loadKey(''));
});

test('crypto: encrypt/decrypt round-trips a sensitive ID', () => {
  const key = loadKey(KEY_B64);
  const sensitiveId = '234567890123';
  const blob = encrypt(sensitiveId, key);
  assert.notEqual(blob, sensitiveId, 'stored blob is not plaintext');
  assert.ok(!blob.includes(sensitiveId), 'plaintext does not leak into blob');
  assert.equal(decrypt(blob, key), sensitiveId);
});

test('crypto: null/empty handling', () => {
  const key = loadKey(KEY_B64);
  assert.equal(encrypt('', key), null);
  assert.equal(encrypt(null, key), null);
  assert.equal(decrypt(null, key), null);
});

test('crypto: tampered ciphertext fails authentication', () => {
  const key = loadKey(KEY_B64);
  const blob = encrypt('234567890123', key);
  const bytes = Buffer.from(blob, 'base64');
  bytes[bytes.length - 1] ^= 0xff; // flip last byte
  const tampered = bytes.toString('base64');
  assert.throws(() => decrypt(tampered, key), /auth/i);
});

test('crypto: wrong key cannot decrypt', () => {
  const blob = encrypt('234567890123', loadKey(KEY_B64));
  assert.throws(() => decrypt(blob, loadKey(KEY_HEX)));
});
