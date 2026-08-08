import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAddressFromBrowserState,
  resolveSiteAddress,
} from '../src/portal/site-address.js';

const SAMPLE_STATE = `
URL: https://www.zepto.com/
[4]<button aria-haspopup=dialog aria-label=Other />
  [2]<h3 data-testid=user-address />
    <span>Other</span>
    <span>-</span>
    [2]<span>Scaler, Scaler , 4711, Velankani Drive, below HDFC Bank, Doddathoguru, Electronics City Phase 1, Electronic City, Bengal…</span>
  [3]<svg />
`;

test('site-address: extracts full Zepto address from browser state', () => {
  const addr = extractAddressFromBrowserState(SAMPLE_STATE);
  assert.ok(addr);
  assert.match(addr, /Scaler/i);
  assert.match(addr, /Electronics City/i);
  assert.ok(!/^Other$/i.test(addr));
});

test('site-address: ignores noise labels', () => {
  const addr = extractAddressFromBrowserState(`
    data-testid=user-address
    <span>Other</span>
    <span>-</span>
    <span>Select Location</span>
  `);
  assert.equal(addr, null);
});

test('site-address: resolve prefers browser state over empty location JSON', () => {
  const addr = resolveSiteAddress(
    { selected: true, label: '', area: '', city: '', pincode: '' },
    SAMPLE_STATE
  );
  assert.match(addr, /Velankani Drive/i);
});

test('site-address: falls back to location JSON fields', () => {
  const addr = resolveSiteAddress(
    { label: 'Home', area: 'Indiranagar', city: 'Bengaluru', pincode: '560038' },
    ''
  );
  // "Home" is treated as a noise label; keep the concrete place fields.
  assert.equal(addr, 'Indiranagar, Bengaluru, 560038');
});
