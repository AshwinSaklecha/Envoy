/**
 * Transcript quality helpers for the voice loop.
 * Tuned from live call CA495981… (2026-08-06): kn-IN mojibake scraps +
 * overlapping turns while Gemini was on get_profile.
 */

/** Languages we trust for TTS + STT pin after first confident detection. */
export const PINNABLE_LANGUAGES = new Set([
  'hi-IN',
  'en-IN',
  'ta-IN',
  'te-IN',
  'bn-IN',
  'mr-IN',
  'gu-IN',
  'kn-IN',
  'ml-IN',
  'pa-IN',
  'or-IN',
  'as-IN',
]);

/**
 * Drop empty / garbage STT fragments before they reach the LLM.
 * @param {string} text
 */
export function isUsableTranscript(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  if (!t) return false;
  if (t.includes('\uFFFD')) return false;
  // Require at least 2 letters (Latin, Devanagari, etc.) — allows "ji"/"haan".
  const letters = t.match(/\p{L}/gu) || [];
  if (letters.length < 2) return false;
  // Reject strings that are mostly non-letters (noise symbols).
  const letterRatio = letters.length / t.replace(/\s/g, '').length;
  if (letterRatio < 0.35 && letters.length < 6) return false;
  return true;
}

/**
 * Prefer a pinnable language code; otherwise keep previous.
 * @param {string|null|undefined} detected
 * @param {string} current
 */
export function resolvePinnedLanguage(detected, current = 'hi-IN') {
  if (detected && PINNABLE_LANGUAGES.has(detected)) return detected;
  return current;
}
