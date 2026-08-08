import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactPII, maskSensitiveId } from '../src/logger.js';

test('pii: maskSensitiveId shows last 4 only', () => {
  assert.equal(maskSensitiveId('234567890123'), 'XXXX-XXXX-0123');
  assert.equal(maskSensitiveId('2345 6789 0123'), 'XXXX-XXXX-0123');
});

test('pii: redactPII masks sensitive ID patterns in free text', () => {
  const out = redactPII('ID number 2345-6789-0123 is on file');
  assert.ok(!out.includes('2345'));
  assert.ok(out.includes('XXXX-XXXX-XXXX'));
});

test('pii: redactPII masks OTP-labelled digits', () => {
  // Conservative by design: only "OTP/code/pin" directly followed by digits.
  assert.ok(!redactPII('OTP: 482913').includes('482913'));
  assert.ok(!redactPII('code-991122').includes('991122'));
  // Bare numbers without OTP label are left alone (avoids nuking phone digits).
  assert.ok(redactPII('call 9876543210').includes('9876543210'));
});
