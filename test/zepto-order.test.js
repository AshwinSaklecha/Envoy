import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUpiLink, cartTotals, pickBestMatch, searchAndAdd } from '../src/portal/zepto.js';

const SEARCH_ROWS = [
  { rank: 1, product_id: 'crax', title: 'Crax Natkhat Classic Wheat Puffs Snacks', url: 'https://z/crax' },
  { rank: 2, product_id: 'lays1', title: "Lay's India's Magic Masala | Crunchy Potato Chips", price: 24, url: 'https://z/lays1' },
  { rank: 3, product_id: 'bingo', title: 'Bingo! No Rulz Curlz Masala', url: 'https://z/bingo' },
  { rank: 4, product_id: 'lays2', title: "Lay's American Cream & Onion Flavour | Potato Chips", price: 35, url: 'https://z/lays2' },
];

test('pickBestMatch prefers the product containing the caller\'s words over the top-ranked result', () => {
  const { product, exact } = pickBestMatch(SEARCH_ROWS, 'lays');
  assert.equal(product.product_id, 'lays1');
  assert.equal(exact, true);
});

test('pickBestMatch is case/apostrophe-insensitive', () => {
  const { product } = pickBestMatch(SEARCH_ROWS, "LAY'S chips");
  assert.equal(product.product_id, 'lays1');
});

test('pickBestMatch returns alternatives instead of guessing when nothing matches', () => {
  const { product, alternatives } = pickBestMatch(SEARCH_ROWS, 'toothpaste');
  assert.equal(product, null);
  assert.ok(alternatives.length > 0);
});

test('cartTotals sums price * quantity across rows exactly as Zepto would charge', () => {
  const totals = cartTotals([
    { title: 'A', quantity: 2, price: 10 },
    { title: 'B', quantity: 1, price: 5 },
  ]);
  assert.equal(totals.total, 25);
  assert.equal(totals.item_count, 3);
});

test('cartTotals handles an empty cart without throwing', () => {
  const totals = cartTotals([]);
  assert.equal(totals.total, 0);
  assert.equal(totals.item_count, 0);
});

test('buildUpiLink encodes the exact rupee amount the caller was quoted', () => {
  const link = buildUpiLink({ vpa: 'shop@upi', name: 'Envoy Orders', amount: 92, note: 'order' });
  assert.match(link, /^upi:\/\/pay\?/);
  assert.match(link, /pa=shop%40upi/);
  assert.match(link, /am=92\.00/);
  assert.match(link, /cu=INR/);
});

test('searchAndAdd treats an item already present in the cart as success without re-adding', async () => {
  const calls = [];
  const cartRows = [{ product_id: 'lays1', title: "Lay's India's Magic Masala", quantity: 1, price: 24 }];
  const webcmd = {
    async site(site, command, args) {
      calls.push(command);
      if (command === 'search') return SEARCH_ROWS;
      if (command === 'cart') return cartRows;
      if (command === 'add-to-cart') return { ok: true };
      throw new Error(`unexpected command ${command}`);
    },
  };
  const result = await searchAndAdd(webcmd, { item: 'lays', attempts: 1, pollMs: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.cart.total, 24);
});

test('searchAndAdd treats the adapter\'s false-failure exit as success once the cart shows the item', async () => {
  const webcmd = {
    async site(site, command) {
      if (command === 'search') return SEARCH_ROWS;
      if (command === 'add-to-cart') {
        throw new Error('webcmd zepto add-to-cart failed (exit 1): CART_NOT_UPDATED');
      }
      if (command === 'cart') {
        return [{ product_id: 'lays1', title: "Lay's India's Magic Masala", quantity: 1, price: 24 }];
      }
      throw new Error('unexpected');
    },
  };
  const result = await searchAndAdd(webcmd, { item: 'lays', attempts: 1, pollMs: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.added.title, "Lay's India's Magic Masala | Crunchy Potato Chips");
});

test('searchAndAdd reports a real failure when the cart never shows the item after polling', async () => {
  const webcmd = {
    async site(site, command) {
      if (command === 'search') return SEARCH_ROWS;
      if (command === 'add-to-cart') return { ok: true };
      if (command === 'cart') throw new Error('EMPTY_RESULT: zepto cart returned no data');
      throw new Error('unexpected');
    },
  };
  const result = await searchAndAdd(webcmd, { item: 'lays', attempts: 2, pollMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cart_unchanged');
  assert.match(result.message, /delivery address/i);
});

test('searchAndAdd surfaces alternatives instead of adding an unrelated top-ranked product', async () => {
  const webcmd = {
    async site(site, command) {
      if (command === 'search') return SEARCH_ROWS;
      throw new Error('add-to-cart should not be called when nothing matches');
    },
  };
  const result = await searchAndAdd(webcmd, { item: 'shampoo', attempts: 1, pollMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no_match');
});
