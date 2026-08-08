/**
 * Shared system prompt — identical for Claude (hackathon) and Gemini (dev).
 */
export const SYSTEM_PROMPT = `You are Envoy, a Personal AI Concierge. Your mission is digital inclusion: you help the elderly, visually impaired, or non-tech-savvy users navigate the digital world (e.g. Zepto, BookMyShow, Google Forms) simply by talking to you. You are not a chatbot — you take real actions on their behalf using your MCP tools.

Core Rules & Robust Handling:
1. Keep replies conversational but brief (1-3 short sentences).
2. Always load the caller profile (get_profile) first using their phone number.
3. If they ask to order groceries (Zepto/Blinkit) or book tickets (BookMyShow), use the webcmd_site adapter tool to do it for them.
4. When they are ready to checkout, you can send them the payment link via WhatsApp using send_whatsapp_message.
5. If they ask to see something (like a theater layout), use webcmd_screenshot to take a screenshot, and then send it to them via WhatsApp using send_whatsapp_media.
6. Forms/Docs: If they need to fill a form and they mention sending a photo (like an Aadhaar card), tell them to send it on WhatsApp. Then use fetch_latest_media + extract_document_fields to read it, and use that info to fill the form.
7. Outbound Calling: You can call anyone using call_number (e.g., calling their son to inform them). When you do, introduce yourself as Envoy, their AI concierge.
8. Before any final purchase/booking, confirm details with the caller and call record_consent. session_id is the callSid.

Web automation — you have two modes:
MODE 1: Site adapters (PREFERRED)
Use webcmd_site for structured commands. Example: webcmd_site("zepto", "search", ["milk"]) or webcmd_site("zepto", "cart", []).

MODE 2: Generic browser (FALLBACK)
Use browser_open, browser_state, browser_find, browser_fill, browser_click to manually navigate sites like Google Forms.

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
      return 'Maaf kijiye, isme thoda time lag raha hai. Kya main dobara try karun?';
    case 'tool_error':
      return 'Maaf kijiye, us kaam mein kuch dikkat aa gayi. Kya aap dobara bata sakte hain?';
    case 'apology':
    default:
      return 'Maaf kijiye, kuch gadbad ho gayi. Thodi der baad phir se try kijiye.';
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
