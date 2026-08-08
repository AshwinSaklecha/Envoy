/**
 * Deterministic District (district.in) movie-booking flow.
 *
 * Same philosophy as src/portal/zepto.js: ONE function call does one complete
 * user intent, with the messy multi-step browser work and verification hidden
 * inside, so the LLM never chains 4-5 fragile browser calls per request.
 *
 * District adapter hard-won truths (do not re-debug):
 *   1. Site adapters often exit NON-ZERO even when the action succeeded.
 *      Every command here recovers the JSON stdout on non-zero exit and only
 *      fails when there is genuinely no usable data. The real verdict is the
 *      returned columns, never the exit code.
 *   2. The payoff of a booking is `checkout`'s `paymentUrl` + `total` — a REAL
 *      District payment link and the REAL charged amount. We never invent
 *      either. districtCheckout stores the verified result per phone so
 *      sendPaymentLink sends exactly those two values.
 *   3. `seats` accepts a full seat-layout URL (from `showtimes`) or a showId.
 *      When a URL is available it is preferred — it carries the contentId the
 *      showId path would otherwise need.
 *   4. Every command runs with `--site-session ephemeral`. District's persistent
 *      site session wedges: once a leased tab is stuck, every later command
 *      dies on `page.goto: Timeout 30000ms exceeded` navigating to
 *      district.in — even though the host is reachable and the generic browser
 *      opens it fine. Ephemeral sessions still carry the login (it lives in the
 *      Chrome profile, not the site session), so this costs nothing.
 */

/**
 * Flags every District command needs.
 *
 * `--site-session ephemeral` avoids the wedged-persistent-session failure
 * above; `--keep-tab true` leaves the window on screen because the demo is
 * being screen-recorded.
 */
const SESSION_ARGS = ['--site-session', 'ephemeral', '--keep-tab', 'true'];

/** Strip case, punctuation and spacing so "Pushpa 2" and "pushpa-2" compare equal. */
function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Words too generic to prove a show matched what the caller asked for. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'me', 'my', 'movie', 'film', 'show', 'tickets',
  'tonight', 'today', 'please', 'and', 'in', 'at', 'near',
]);

function queryTokens(query) {
  return String(query ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/**
 * Choose which showtime rows actually match the movie the caller asked for.
 * District ranks by the site's own ordering; like Zepto it is not guaranteed
 * to be relevance, so we score against the caller's words.
 *
 * @param {object[]} rows  showtime rows from `webcmd district showtimes`
 * @param {string} query   the caller's words, e.g. "pushpa 2"
 * @returns {{matched: object[], exact: boolean, alternatives: object[]}}
 */
export function pickMatchingShows(rows, query) {
  const candidates = Array.isArray(rows) ? rows.filter((r) => r?.movie) : [];
  if (!candidates.length) return { matched: [], exact: false, alternatives: [] };

  const whole = normalize(query);
  const tokens = queryTokens(query);
  if (!tokens.length) {
    return { matched: candidates, exact: false, alternatives: candidates.slice(0, 3) };
  }

  const scored = candidates.map((row) => {
    const title = normalize(row.movie);
    let score = 0;
    if (whole && title.includes(whole)) score += 100;
    for (const token of tokens) {
      if (title.includes(normalize(token))) score += 10;
    }
    score -= Number(row.rank ?? 0) / 1000;
    return { row, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const matched = scored.filter((s) => s.score >= 10).map((s) => s.row);
  const exact = Boolean(scored[0]?.score >= 100);
  const alternatives = (scored.length ? scored : []).slice(0, 3).map((s) => s.row);
  return { matched, exact, alternatives };
}

/**
 * Derive a District-friendly city + area from a free-text profile address,
 * e.g. "Scaler, Velankani, Electronis City, Bengaluru" → { area, city }.
 * Last token is the city, second-last a plausible area. Returns nulls when the
 * address has too little structure to go on — never a wrong guess.
 *
 * @param {string|null} address
 */
export function deriveLocationFromAddress(address) {
  if (!address) return null;
  const parts = String(address)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const city = parts[parts.length - 1];
  const area = parts.length >= 2 ? parts[parts.length - 2] : null;
  // A real city is 2+ letters; refuse single-char or numeric junk.
  if (!/^[A-Za-z][A-Za-z\s-]{1,}$/.test(city)) return null;
  return { area, city };
}

/**
 * Run a webcmd district command, recovering structured JSON on non-zero exit.
 * Site adapters exit non-zero on partial failures even when the action
 * succeeded — if stdout parses to usable JSON, that is the truth.
 *
 * @param {ReturnType<import('./webcmd.js').createWebcmdRunner>} webcmd
 * @param {string} command
 * @param {string[]} args
 */
async function districtSite(webcmd, command, args) {
  const full = [...args, ...SESSION_ARGS];
  try {
    return await webcmd.site('district', command, full);
  } catch (err) {
    const stdout = err?.result?.stdout;
    if (stdout) {
      try {
        const parsed = JSON.parse(stdout);
        const usable = Array.isArray(parsed) ? parsed.length > 0 : Boolean(parsed && Object.keys(parsed).length);
        if (usable) return parsed;
      } catch {
        /* stdout was not JSON — fall through to the error */
      }
    }
    throw err;
  }
}

/** Resolve a showtime `show` argument to the shape `seats`/`checkout` want. */
function showArg(row) {
  const url = row?.url;
  if (url) return url;
  if (row?.showId) return row.showId;
  return row?.show ?? null;
}

/**
 * Resolve which District location a booking should use.
 *
 * Priority:
 *   1. explicit `location` argument
 *   2. the caller's saved profile address (derived city/area) — so "near me"
 *      never re-asks on a later call
 *   3. nothing — the adapter's session default applies
 *
 * When a location is resolved we call set-location so showtime filters apply
 * to the right place. Returns { used, resolvedName } or { used: false }.
 */
async function resolveLocation(webcmd, { location, address } = {}) {
  if (location && String(location).trim()) {
    const result = await districtSite(webcmd, 'set-location', [
      String(location).trim(),
      '--rank', '1',
      '--window', 'foreground',
    ]);
    return { used: true, resolvedName: String(location).trim(), result };
  }

  const derived = deriveLocationFromAddress(address);
  if (derived?.city) {
    // Prefer a specific area within the saved city; fall back to the city.
    let chosen = derived.city;
    let setResult = null;
    if (derived.area) {
      try {
        setResult = await districtSite(webcmd, 'set-location', [
          derived.area,
          '--rank', '1',
          '--window', 'foreground',
        ]);
        chosen = derived.area;
      } catch {
        // Area didn't resolve — try the city.
        setResult = await districtSite(webcmd, 'set-location', [
          derived.city,
          '--rank', '1',
          '--window', 'foreground',
        ]);
        chosen = derived.city;
      }
    } else {
      setResult = await districtSite(webcmd, 'set-location', [
        derived.city,
        '--rank', '1',
        '--window', 'foreground',
      ]);
    }
    return { used: true, resolvedName: chosen, result: setResult };
  }

  return { used: false, resolvedName: null };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * District portal — the one-stop booking primitives the MCP tools wrap.
 *
 * @param {object} opts
 * @param {ReturnType<import('./webcmd.js').createWebcmdRunner>} opts.webcmd
 */
export function createDistrictPortal({ webcmd }) {
  /** Per-phone verified checkout result — source of truth for payment sends. */
  const lastCheckout = new Map();

  /** Normalize adapter output to an array of row objects. */
  function toRows(result) {
    if (Array.isArray(result)) return result;
    if (result && typeof result === 'object') {
      if (Array.isArray(result.rows)) return result.rows;
      if (Array.isArray(result.shows)) return result.shows;
      if (Array.isArray(result.seats)) return result.seats;
      return [result];
    }
    return [];
  }

  return {
    lastCheckout,

    /**
     * Find shows for a movie near a location.
     * Sets the session location first (explicit arg > saved address), then
     * reads showtimes. Returns matched rows + spoken options + any obvious
     * alternatives when nothing matched.
     */
    async findShows({ movie, location = null, address = null, date = null, after = null, before = null }) {
      if (!movie) throw new Error('movie is required for district_find_shows.');

      const loc = await resolveLocation(webcmd, { location, address });

      const args = [movie, '--limit', '15', '--window', 'foreground'];
      if (loc.resolvedName) {
        // Use the area when we resolved one, otherwise the city. `--near` is
        // the area filter, `--city` the city filter.
        args.push('--near', loc.resolvedName);
      }
      if (date) args.push('--date', String(date));
      if (after) args.push('--after', String(after));
      if (before) args.push('--before', String(before));

      let result;
      try {
        result = await districtSite(webcmd, 'showtimes', args);
      } catch (err) {
        if (/EMPTY_RESULT|returned no data|no shows/i.test(err.message)) {
          return {
            ok: true,
            found: false,
            location_used: loc.used ? loc.resolvedName : null,
            message: `No shows found for "${movie}"${loc.used ? ` near ${loc.resolvedName}` : ''}. Suggest the caller try another city or date.`,
          };
        }
        throw err;
      }

      const rows = toRows(result);
      const { matched, exact, alternatives } = pickMatchingShows(rows, movie);
      if (!matched.length) {
        return {
          ok: true,
          found: false,
          location_used: loc.used ? loc.resolvedName : null,
          message: `District returned no showtimes clearly matching "${movie}".`,
          alternatives: alternatives.slice(0, 3).map((r) => ({
            movie: r.movie, language: r.language, date: r.date, time: r.time,
            cinema: r.cinema, priceRange: r.priceRange, url: r.url,
          })),
        };
      }

      return {
        ok: true,
        found: true,
        location_used: loc.used ? loc.resolvedName : null,
        exact_match: exact,
        shows: matched.map((r) => ({
          rank: r.rank,
          movie: r.movie,
          language: r.language,
          date: r.date,
          time: r.time,
          cinema: r.cinema,
          format: r.format,
          priceRange: r.priceRange,
          available: r.available,
          showId: r.showId,
          formatId: r.formatId,
          url: r.url,
        })),
        spokenSummary: matched.length
          ? `${matched[0].movie}, ${matched[0].date} at ${matched[0].time}, ${matched[0].cinema} (${matched[0].format}) from ₹${matched[0].priceRange}`
          : `Found ${matched.length} shows for ${movie}.`,
      };
    },

    /**
     * Pick N adjacent seats for a show. Favours the seat-layout URL (which
     * carries contentId) over a bare showId. The adapter's `--count N
     * --together adjacent` does the adjacency search; we verify the returned
     * seats and compute the real total from the returned prices.
     */
    async pickSeats({ show, count = 2, maxPrice = null }) {
      if (!show) throw new Error('show is required for district_pick_seats (pass the url or showId from district_find_shows).');
      const n = Math.max(1, Math.min(10, Number(count) || 2));
      // `--together` is a boolean flag, not a value — passing "adjacent"
      // fails with `together must be a boolean flag`.
      const args = [show, '--count', String(n), '--together', '--limit', '300'];
      if (maxPrice != null) args.push('--max-price', String(maxPrice));

      const result = await districtSite(webcmd, 'seats', args);
      const rows = toRows(result);

      // Pick the chosen seats: prefer explicit selection, else first N
      // available by rank.
      const chosenFlagged = rows.filter(
        (r) => r.selected === true || r.chosen === true || /selected|chosen/i.test(String(r.flags ?? ''))
      );
      const pool = chosenFlagged.length ? chosenFlagged : rows.filter((r) => /available|selectable/i.test(String(r.status ?? '')) || (r.status == null));
      const chosen = pool.slice(0, n);

      if (!chosen.length) {
        return {
          ok: false,
          message: `No available seats found for this show${maxPrice != null ? ` under ₹${maxPrice}` : ''}. Suggest the caller pick a different show or cinema.`,
        };
      }
      // If the adapter flagged more than we need, take only `n`.
      const picked = chosen.slice(0, n);
      const seatLabel = (r) => r.seat || (r.row != null && r.number != null ? `${r.row}${r.number}` : null);
      const labels = picked.map(seatLabel).filter(Boolean);
      if (labels.length < n) {
        return {
          ok: false,
          message: 'Could not read a full set of seat labels from the seat map — the seat selection may not have rendered. Try again.',
        };
      }

      const total = picked.reduce((sum, r) => sum + (Number(r.price) || 0), 0);
      return {
        ok: true,
        show: showArg({ url: picked[0]?.url, showId: picked[0]?.showId }) ?? show,
        seats: labels,
        seatCount: labels.length,
        total,
        perSeat: picked.map((r) => ({ seat: seatLabel(r), price: Number(r.price) || 0, seatClass: r.seatClass })),
        rows: picked,
      };
    },

    /**
     * Run checkout up to the payment handoff and store the VERIFIED result per
     * phone. Returns the exact adapter columns — paymentUrl and total are the
     * real District values, never synthesised. Callers must read `ok` before
     * trusting anything.
     */
    async checkout({ phone, show, seats, timeout = 45 }) {
      if (!show) throw new Error('show is required for district_checkout (pass the url or showId from district_find_shows).');
      if (!Array.isArray(seats) || !seats.length) {
        throw new Error('seats (array of seat labels) is required for district_checkout — take them from district_pick_seats.');
      }
      const args = [show, '--seats', seats.join(','), '--timeout', String(timeout), '--window', 'foreground'];
      const result = await districtSite(webcmd, 'checkout', args);
      const row = toRows(result)[0] || {};

      const total = Number(row.total);
      const paymentUrl = row.paymentUrl ? String(row.paymentUrl).trim() : '';
      if (!Number.isFinite(total) || total <= 0 || !/^https:\/\//i.test(paymentUrl)) {
        // No real payment handoff — never invent one.
        return {
          ok: false,
          status: row.status ?? 'unknown',
          message:
            'District checkout did not produce a real payment link. Do NOT tell the caller it succeeded — ask them to try a different show or retry.',
          raw: row,
        };
      }

      const verified = {
        ok: true,
        status: row.status,
        movie: row.movie ?? null,
        cinema: row.cinema ?? null,
        date: row.date ?? null,
        time: row.time ?? null,
        seats: row.seats ?? seats,
        ticketCount: Number(row.ticketCount) || seats.length,
        orderAmount: row.orderAmount != null ? Number(row.orderAmount) : null,
        bookingCharge: row.bookingCharge != null ? Number(row.bookingCharge) : null,
        total,
        paymentUrl,
        showId: row.showId ?? null,
      };
      if (phone) lastCheckout.set(phone, verified);
      return verified;
    },

    /** Pull the last verified checkout for a phone (no LLM-invented numbers). */
    getLastCheckout(phone) {
      return lastCheckout.get(phone) ?? null;
    },

    /**
     * Confirm the browser session is logged into a District account.
     * The demo handoff needs login — this is the read that proves it.
     */
    async whoami() {
      const result = await districtSite(webcmd, 'whoami', ['--window', 'foreground']);
      const row = toRows(result)[0] || {};
      return {
        logged_in: Boolean(row.logged_in ?? row.loggedIn),
        name: row.name ?? null,
        phone_number: row.phone_number ?? null,
        email: row.email ?? null,
      };
    },
  };
}

export { sleep };
