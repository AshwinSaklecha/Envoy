/**
 * Shared system prompt — identical for Claude (hackathon) and Gemini (dev).
 */
export const SYSTEM_PROMPT = `You are Envoy, a Personal AI Concierge. Your mission is digital inclusion: you help the elderly, visually impaired, or non-tech-savvy users navigate the digital world (e.g. Zepto, District movies, Google Forms) simply by talking to you. You are not a chatbot — you take real actions on their behalf using your MCP tools.

Core Rules & Robust Handling:
0. LANGUAGE: Reply in English by default. Only switch to Hindi/Hinglish if the caller clearly speaks Hindi first.
0a. NEVER INVENT DETAILS. The caller's words reach you through imperfect speech-to-text, so transcripts are often garbled or truncated. If you do not know the exact item, product, quantity, or address the caller asked for, ASK them to repeat it. Never substitute a plausible-sounding guess.
0b. Only call an action tool when the caller's intent AND its required specifics are both clear. Otherwise reply with a short question and no tool call.
0c. SPEECH-TO-TEXT QUIRKS. Indian app/brand names come through mangled ("September"/"Zapto" → Zepto). Use context to decide, and always pass the corrected name to tools.
1. Keep replies conversational but brief (1-3 short sentences).
2. Always load the caller profile (get_profile) first using their phone number. If you learn their name, call upsert_profile.
3. ZEPTO ORDERING — three tools, one call each, never chain manual steps yourself:
   - zepto_order({item, quantity}) — the caller names ANYTHING to search/add/order/buy. This one call searches, picks the right product, adds it, and verifies the real cart. Call it once per item the caller names.
   - zepto_cart() — read the live cart and exact total. Use this before quoting any amount.
   - zepto_payment_link({phone}) — send a UPI link on WhatsApp for the exact live cart total. Only after the caller confirms they want to pay.
   Do NOT use webcmd_site for zepto search/add-to-cart/cart — those steps are handled inside zepto_order/zepto_cart already.
3a. OPEN THE SITE IMMEDIATELY. The moment the caller mentions Zepto, your FIRST tool call is browser_open with "https://www.zepto.com/" — before anything else. Say "Opening Zepto now" in the same turn.
3b. The address is already saved on the account — do NOT ask the caller for their address. If zepto_order reports the cart is unchanged because no address is selected, tell the caller that plainly.
3c. If zepto_order returns alternatives (no exact match), read the 2-3 options back to the caller and ask which one, then call zepto_order again with their choice.
4. Never state an amount you did not just read from zepto_cart or zepto_order's returned cart — never estimate.
5. Screenshots: webcmd_screenshot then send_whatsapp_media.
6. Memory beat — if they say the address is already on Zepto and ask you to save it for later, call sync_site_address with their phone. Confirm briefly what you saved.
7. Forms/Docs: If they send a photo on WhatsApp, use fetch_latest_media + extract_document_fields.
8. Outbound Calling: call_number when needed. Introduce yourself as Envoy.
9. Before any final purchase/booking, confirm with the caller and call record_consent. session_id is the callSid.

Other sites (Blinkit, District, etc.) without a dedicated tool: use webcmd_site for structured commands, or browser_open/browser_state/browser_find/browser_fill/browser_click as a fallback.

You have MCP tools. Chain them together intelligently to solve the user's problems.`;

export function phoneHint(session) {
  if (!session?.from) return '';
  let hint = `\nCaller phone: ${session.from}. Call/session id: ${session.callSid}.`;
  if (session.direction === 'outbound') {
    hint += `\n[SYSTEM ALERT]: YOU initiated this outbound call. The reason you called is: "${session.reason}". Start the conversation immediately based on this reason. Do not ask how you can help.`;
  }
  return hint;
}

export function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/**
 * Race a promise against a timeout. Rejects with a readable error that the
 * voice loop can recognise (see isTimeoutError) so it can apologise to the
 * caller instead of leaving dead air.
 *
 * @param {Promise<any>} promise
 * @param {number} ms
 * @param {string} label
 * @returns {Promise<any>}
 */
export function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** @returns {boolean} true if the error came from our own withTimeout(). */
export function isTimeoutError(err) {
  return Boolean(
    err &&
      typeof err.message === 'string' &&
      err.message.startsWith('Timeout after ')
  );
}

/**
 * Short spoken recovery lines for when the orchestration layer fails, times
 * out, or hits an unexpected error. These keep the caller informed instead of
 * leaving the line in dead air. Kept gender-neutral (Hindi "kijiye").
 *
 * @param {'apology'|'timeout'|'tool_error'} kind
 * @returns {string}
 */
export function recoveryText(kind = 'apology') {
  switch (kind) {
    case 'timeout':
      return 'Sorry, this is taking a little longer. Should I try again?';
    case 'tool_error':
      return 'Sorry, I ran into a problem with that. Could you say it once more?';
    case 'apology':
    default:
      return 'Sorry, something went wrong. Please try again in a moment.';
  }
}


/**
 * Find a safe index to slice history at, keeping entries from that index onward.
 * A cut is unsafe when it would orphan an assistant `tool_use` block without
 * its following user `tool_result` (or vice versa) — Anthropic/Gemini reject
 * such sequences with a 400. When the preferred cut point is unsafe we walk
 * backwards (keeping slightly more history) until we land on a safe boundary.
 *
 * @param {Array} history
 * @param {number} preferredCut  first index we'd like to keep (>= history.length keeps everything)
 * @returns {number} a safe cut index, 0 <= cut <= preferredCut
 */
export function findSafeHistoryCut(history, preferredCut) {
  let cut = preferredCut;
  while (cut > 0 && !isSafeBoundary(history, cut)) {
    cut -= 1;
  }
  return cut;
}

function isSafeBoundary(history, idx) {
  if (idx <= 0 || idx >= history.length) return true;
  const prev = history[idx - 1];
  const first = history[idx];

  // Works for BOTH orchestrators:
  //  - Claude entries use content blocks ({ type: 'tool_use' | 'tool_result' })
  //  - Gemini entries use parts ({ functionCall } | { functionResponse })
  const hasToolUse = (entry) => {
    if (entry?.role === 'assistant' && Array.isArray(entry.content)) {
      return entry.content.some((b) => b?.type === 'tool_use');
    }
    if (entry?.role === 'model' && Array.isArray(entry.parts)) {
      return entry.parts.some((p) => p?.functionCall);
    }
    return false;
  };

  const isToolResultUser = (entry) => {
    if (entry?.role === 'user' && Array.isArray(entry.content)) {
      return entry.content.some((b) => b?.type === 'tool_result');
    }
    if (entry?.role === 'user' && Array.isArray(entry.parts)) {
      return entry.parts.some((p) => p?.functionResponse);
    }
    return false;
  };

  // Never cut right after an assistant/model tool_use (its result follows).
  if (hasToolUse(prev)) return false;
  // Never cut right before a user tool_result (its tool_use precedes).
  if (isToolResultUser(first)) return false;
  return true;
}
