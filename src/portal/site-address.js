/**
 * Read the caller's delivery address out of a grocery site.
 *
 * Scraping visible DOM text is unreliable: Zepto's header chip renders only a
 * placeholder ("Other" / "-") until expanded, and the surrounding text is full
 * of product names, so a live call once saved "apple" as the caller's address.
 * Zepto keeps the real thing in localStorage, so we read that first and treat
 * the DOM as a last resort.
 */

/**
 * JS evaluated in the page to pull Zepto's stored addresses.
 *
 * `user-position` holds the currently selected delivery address; `userAddresses`
 * holds every address on the account. Both are Zustand-persisted, so the payload
 * is sometimes a JSON string nested under `value`.
 */
export const ZEPTO_ADDRESS_SCRIPT = `(() => {
  var read = function (key) {
    try {
      var raw = JSON.parse(localStorage.getItem(key) || 'null');
      if (!raw) return null;
      if (typeof raw.value === 'string') return JSON.parse(raw.value).state;
      return raw.state || raw;
    } catch (e) { return null; }
  };
  var pos = read('user-position');
  var all = read('userAddresses');
  var active = pos ? pos.userPosition : null;
  var list = (all && all.usersAddresses) || [];
  var fmt = function (a) {
    if (!a) return null;
    return a.googleFormattedAddress
      || (a.googleMapsLocationData && a.googleMapsLocationData.formattedAddress)
      || null;
  };
  return JSON.stringify({
    active: fmt(active),
    saved: list.map(fmt).filter(Boolean)
  });
})()`;

/**
 * Pick the best address out of the JSON produced by ZEPTO_ADDRESS_SCRIPT.
 * @param {string|object|null} raw
 * @returns {string|null}
 */
export function parseStoredAddress(raw) {
  if (!raw) return null;
  let data = raw;
  if (typeof data === 'string') {
    const text = data.trim();
    if (!text) return null;
    // webcmd prints the evaluated value, sometimes with surrounding log noise.
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      data = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (typeof data !== 'object') return null;

  const active = cleanAddress(data.active);
  if (isRealAddress(active)) return active;
  for (const candidate of Array.isArray(data.saved) ? data.saved : []) {
    const cleaned = cleanAddress(candidate);
    if (isRealAddress(cleaned)) return cleaned;
  }
  return null;
}

/**
 * A real delivery address has some length and looks like a street address
 * rather than a chip label or a product name.
 * @param {string} value
 */
function isRealAddress(value) {
  const text = cleanAddress(value);
  if (!text || text.length < 12) return false;
  if (isNoiseLabel(text)) return false;
  // Real addresses carry structure: multiple comma-separated parts, or a PIN.
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length >= 2 || /\b\d{6}\b/.test(text);
}

/**
 * @param {string} stateText
 * @returns {string|null}
 */
export function extractAddressFromBrowserState(stateText) {
  const text = String(stateText ?? '');
  if (!text.trim()) return null;

  // Prefer the expanded user-address block (longest meaningful span nearby).
  const userAddrIdx = text.search(/data-testid=user-address|user-address/i);
  if (userAddrIdx >= 0) {
    const window = text.slice(userAddrIdx, userAddrIdx + 1200);
    const spans = [...window.matchAll(/<span[^>]*>\s*([^<]{8,220})\s*<\/span>/gi)]
      .map((m) => cleanAddress(m[1]))
      .filter((s) => s && !isNoiseLabel(s));
    if (spans.length) {
      // Longest non-noise span is usually the full address line.
      spans.sort((a, b) => b.length - a.length);
      return spans[0];
    }
  }

  // Fallback: look for a line that looks like an Indian street address.
  const lines = text
    .split(/\r?\n/)
    .map((l) =>
      cleanAddress(
        l
          .replace(/<[^>]+>/g, ' ')
          .replace(/^[\s>|*-]+/, '')
          .replace(/^\[[\d]+\]/, '')
      )
    )
    .filter(
      (l) =>
        l &&
        l.length >= 12 &&
        !isNoiseLabel(l) &&
        !/=/.test(l) && // skip attribute dumps like data-testid=user-address
        !/^https?:/i.test(l) &&
        !/^url:/i.test(l) &&
        /[a-zA-Z]{3,}/.test(l)
    );

  const withCityHint = lines.find((l) =>
    /\b(road|nagar|colony|sector|phase|city|bengal|bangalore|mumbai|delhi|hyderabad|chennai|pune|gurgaon|noida|electronic)\b/i.test(
      l
    )
  );
  return withCityHint || lines[0] || null;
}

/**
 * Build a spoken/saved address from zepto location JSON + browser state.
 * @param {object|null} locationResult
 * @param {string} stateText
 */
export function resolveSiteAddress(locationResult, stateText) {
  const fromState = extractAddressFromBrowserState(stateText);
  if (fromState) return fromState;

  const loc = normalizeLocationRow(locationResult);
  if (!loc) return null;

  const parts = [loc.label, loc.area, loc.city, loc.pincode]
    .map((p) => cleanAddress(p))
    .filter((p) => p && !isNoiseLabel(p));
  if (parts.length) return [...new Set(parts)].join(', ');

  return null;
}

function normalizeLocationRow(locationResult) {
  if (!locationResult) return null;
  if (Array.isArray(locationResult)) return locationResult[0] || null;
  if (typeof locationResult === 'object') return locationResult;
  return null;
}

function cleanAddress(s) {
  return String(s ?? '')
    .replace(/\u2026/g, '...')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—|]+/, '')
    .trim();
}

function isNoiseLabel(s) {
  const t = s.toLowerCase();
  return (
    t === 'other' ||
    t === '-' ||
    t === 'select location' ||
    t === 'home' ||
    t === 'work' ||
    t === 'login' ||
    t === 'cart' ||
    t === 'profile' ||
    t === 'search for' ||
    /^delivery in/i.test(t) ||
    /^\d+\s*minutes?$/i.test(t)
  );
}
