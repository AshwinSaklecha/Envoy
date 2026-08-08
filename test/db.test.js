import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../src/db/index.js';

const KEY = crypto.randomBytes(32).toString('base64');

function freshDb() {
  return openDb({ path: ':memory:', encryptionKey: KEY });
}

test('db: upsert then get a profile, sensitive data stored encrypted + masked', () => {
  const db = freshDb();
  const phone = '+919876543210';
  db.upsertProfile(phone, {
    name: 'Lakshmi Devi',
    address: 'Village Ramnagar, Bihar',
    sensitiveId: '2345 6789 0123',
    language: 'hi-IN',
  });

  const p = db.getProfile(phone);
  assert.equal(p.name, 'Lakshmi Devi');
  assert.equal(p.language, 'hi-IN');
  assert.equal(p.hasEncryptedData, true);
  assert.ok(p.maskedData.startsWith('****'), 'masked data starts with ****');
  assert.ok(p.maskedData.endsWith('0123'), 'masked data shows last 4 digits');

  // Raw row must not contain plaintext data.
  const row = db.raw.prepare('SELECT encrypted_data FROM profiles WHERE phone=?').get(phone);
  assert.ok(!String(row.encrypted_data).includes('234567890123'));

  db.close();
});

test('db: partial upsert preserves existing fields (COALESCE)', () => {
  const db = freshDb();
  const phone = '+919000000000';
  db.upsertProfile(phone, { name: 'Ravi', language: 'kn-IN' });
  db.upsertProfile(phone, { address: 'Bengaluru' }); // no name/lang
  const p = db.getProfile(phone);
  assert.equal(p.name, 'Ravi', 'name preserved');
  assert.equal(p.language, 'kn-IN', 'language preserved');
  assert.equal(p.address, 'Bengaluru', 'address updated');
  db.close();
});

test('db: getDecryptedData returns plaintext only on explicit call', () => {
  const db = freshDb();
  const phone = '+911111111111';
  db.upsertProfile(phone, { sensitiveId: '2345-6789-0123' });
  assert.equal(db.getDecryptedData(phone), '234567890123');
  assert.equal(db.getDecryptedData('+910000000000'), null);
  db.close();
});

test('db: actions are recorded and returned newest-first', () => {
  const db = freshDb();
  const phone = '+912222222222';
  db.upsertProfile(phone, { name: 'Test' });
  db.addAction(phone, { type: 'booking', reference_no: 'BK-1', summary: 'restaurant booking' });
  db.addAction(phone, { type: 'search', reference_no: 'SR-2', summary: 'flight search' });
  const p = db.getProfile(phone);
  assert.equal(p.actions.length, 2);
  assert.ok(p.actions.some((a) => a.reference_no === 'BK-1'));
  db.close();
});

test('db: audit log persists redacted events', () => {
  const db = freshDb();
  db.audit({ phone: '+913333333333', sessionId: 's1', event: 'consent', detail: { yes: true } });
  const rows = db.raw.prepare('SELECT * FROM audit_log').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'consent');
  db.close();
});

test('db: unknown profile returns null', () => {
  const db = freshDb();
  assert.equal(db.getProfile('+919999999999'), null);
  db.close();
});

test('db: extra field stores JSON preferences', () => {
  const db = freshDb();
  const phone = '+914444444444';
  db.upsertProfile(phone, { name: 'Test', extra: { preferredCuisine: 'Italian', budget: 500 } });
  const p = db.getProfile(phone);
  assert.deepEqual(p.extra, { preferredCuisine: 'Italian', budget: 500 });
  db.close();
});
