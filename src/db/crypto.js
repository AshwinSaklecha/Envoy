import crypto from 'node:crypto';

/**
 * Authenticated encryption (AES-256-GCM) for sensitive data at rest.
 * GCM gives confidentiality + tamper detection.
 *
 * Serialized form (base64 of): [12-byte IV][16-byte auth tag][ciphertext].
 */

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

/** Parse the configured key (base64 or hex) into a 32-byte Buffer. */
export function loadKey(raw) {
  if (!raw) throw new Error('ENVOY_ENCRYPTION_KEY is not set');
  let key;
  // Try base64 first, then hex.
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, 'hex');
  } else {
    key = Buffer.from(raw, 'base64');
  }
  if (key.length !== 32) {
    throw new Error(
      `ENVOY_ENCRYPTION_KEY must decode to 32 bytes (got ${key.length}). ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
    );
  }
  return key;
}

/** Encrypt a UTF-8 string. Returns base64 blob, or null for empty input. */
export function encrypt(plaintext, key) {
  if (plaintext == null || plaintext === '') return null;
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

/** Decrypt a base64 blob produced by `encrypt`. Returns null for null input. */
export function decrypt(blob, key) {
  if (blob == null || blob === '') return null;
  const buf = Buffer.from(blob, 'base64');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}
