import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConsentStore } from '../src/session/consent.js';

test('consent: grant / has / require', () => {
  const c = createConsentStore();
  assert.equal(c.hasConsent('s1'), false);
  assert.throws(() => c.require('s1'));
  c.grant('s1', 'book a table');
  assert.equal(c.hasConsent('s1'), true);
  assert.doesNotThrow(() => c.require('s1'));
  assert.equal(c.get('s1').summary, 'book a table');
});

test('consent: revoke clears', () => {
  const c = createConsentStore();
  c.grant('s2');
  c.revoke('s2');
  assert.equal(c.hasConsent('s2'), false);
});
