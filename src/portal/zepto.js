/**
 * Deterministic Zepto ordering flow.
 *
 * Driving Zepto by asking the LLM to chain search → pick a URL → add-to-cart →
 * re-read the cart put four fragile round trips between the caller saying
 * "add some Lays" and anything landing in the basket, and any one of them
 * misfiring stalled the call. Everything here is hardcoded instead: one call
 * does the whole sequence and reports what the cart actually contains.
 *
 * Two Zepto behaviours drive the design and are worth stating plainly:
 *
 *   1. `add-to-cart` lies in BOTH directions. It exits non-zero with "the Zepto
 *      cart did not update" while the item is sitting in the cart, because it
 *      checks before the client-side cart re-renders. So its exit status is
 *      ignored entirely and the cart is polled instead.
 *   2. Search ranks by paid placement, not relevance — the top hit for "lays"
 *      is a Crax puffs pack. Picking rank 1 adds the wrong product, so results
 *      are scored against the caller's words.
 */

/** Strip case, punctuation and spacing so "Lay's" and "lays" compare equal. */
function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Words too generic to prove a product matched what the caller asked for. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'me', 'my', 'some', 'one', 'two',
  'pack', 'packet', 'bottle', 'piece', 'pieces', 'please', 'and',
]);

function queryTokens(query) {
  return String(query ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/**
 * Choose the search result that best matches what the caller actually said.
 *
 * @param {object[]} rows  rows from `webcmd zepto search`
 * @param {string} query   the caller's words, e.g. "lays chips"
 * @returns {{product: object|null, exact: boolean, alternatives: object[]}}
 */
export function pickBestMatch(rows, query) {
  const candidates = Array.isArray(rows) ? rows.filter((r) => r?.url) : [];
  if (!candidates.length) return { product: null, exact: false, alternatives: [] };

  const whole = normalize(query);
  const tokens = queryTokens(query);

  const scored = candidates.map((row) => {
    const title = normalize(row.title);
    let score = 0;
    // The caller's whole phrase appearing in the title is the strongest signal.
    if (whole && title.includes(whole)) score += 100;
    for (const token of tokens) {
      if (title.includes(normalize(token))) score += 10;
    }
    // Break ties toward Zepto's own ordering.
    score -= Number(row.rank ?? 0) / 100;
    return { row, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  // A score below one token hit means nothing actually matched and we would be
  // guessing — better to read options back than silently add the wrong thing.
  if (!best || best.score < 10) {
    return {
      product: null,
      exact: false,
      alternatives: candidates.slice(0, 3).map(summarize),
    };
  }

  return {
    product: best.row,
    exact: best.score >= 100,
    alternatives: scored.slice(1, 4).map((s) => summarize(s.row)),
  };
}

function summarize(row) {
  return {
    title: row.title,
    pack_size: row.pack_size,
    price: row.price,
    url: row.url,
  };
}

/** Total the cart exactly as Zepto charges it. */
export function cartTotals(rows) {
  const items = Array.isArray(rows) ? rows : [];
  const item_count = items.reduce((sum, r) => sum + Number(r.quantity || 0), 0);
  const total = items.reduce(
    (sum, r) => sum + Number(r.price || 0) * Number(r.quantity || 0),
    0
  );
  return {
    item_count,
    total,
    items: items.map((r) => ({
      title: r.title,
      pack_size: r.pack_size,
      quantity: r.quantity,
      price: r.price,
    })),
  };
}

/**
 * Build a UPI deep link. Opening this on the caller's phone pre-fills the payee
 * and the exact amount, so the figure quoted on the call is the figure charged.
 *
 * @param {object} opts
 * @param {string} opts.vpa    payee UPI address
 * @param {string} opts.name   payee display name
 * @param {number} opts.amount rupees
 * @param {string} [opts.note] transaction note
 */
export function buildUpiLink({ vpa, name, amount, note }) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: name,
    am: Number(amount).toFixed(2),
    cu: 'INR',
  });
  if (note) params.set('tn', note);
  return `upi://pay?${params.toString()}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read the cart, treating Zepto's empty-cart error as an empty cart.
 *
 * @param {{site: Function}} webcmd
 */
export async function readCart(webcmd) {
  try {
    const rows = await webcmd.site('zepto', 'cart', ['--keep-tab', 'true']);
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    if (/EMPTY_RESULT|returned no data/i.test(err.message)) return [];
    throw err;
  }
}

/**
 * Search Zepto for an item and add the best match to the cart, confirming the
 * result against the real cart rather than the adapter's exit status.
 *
 * @param {{site: Function}} webcmd
 * @param {object} opts
 * @param {string} opts.item        what the caller asked for
 * @param {number} [opts.quantity]
 * @param {number} [opts.attempts]  cart re-reads before giving up
 * @param {number} [opts.pollMs]    delay between cart re-reads
 */
export async function searchAndAdd(
  webcmd,
  { item, quantity = 1, attempts = 4, pollMs = 1500 }
) {
  const rows = await webcmd.site('zepto', 'search', [
    item,
    '--limit',
    '10',
    '--keep-tab',
    'true',
  ]);

  const { product, exact, alternatives } = pickBestMatch(rows, item);
  if (!product) {
    return {
      ok: false,
      reason: 'no_match',
      message: `No Zepto product clearly matches "${item}".`,
      alternatives,
    };
  }

  try {
    await webcmd.site('zepto', 'add-to-cart', [
      product.url,
      '--quantity',
      String(quantity),
      '--keep-tab',
      'true',
    ]);
  } catch {
    // Expected: the adapter frequently reports failure for a successful add.
    // The cart poll below is the real verdict.
  }

  // Presence is the success test, not a bigger quantity: a caller re-ordering
  // something already in the basket still ends up with it in the basket, and
  // each cart read costs ~10s on a live call, so we cannot poll many times.
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const rowsNow = await readCart(webcmd);
    if (quantityOf(rowsNow, product.product_id) > 0) {
      return {
        ok: true,
        added: summarize(product),
        exact_match: exact,
        alternatives,
        cart: cartTotals(rowsNow),
      };
    }
    if (attempt < attempts - 1) await sleep(pollMs);
  }

  return {
    ok: false,
    reason: 'cart_unchanged',
    message:
      `Zepto did not add "${product.title}" to the cart. The usual cause is that no ` +
      'delivery address is selected on the account, so the store cannot accept items.',
    attempted: summarize(product),
  };
}

function quantityOf(rows, productId) {
  const match = (Array.isArray(rows) ? rows : []).find(
    (r) => r.product_id === productId
  );
  return Number(match?.quantity ?? 0);
}
