/**
 * Unattended-filler phrases so the caller never sits in dead air while
 * the orchestrator is thinking or a tool chain is running.
 *
 * These are intentionally short, language-agnostic-ish neutral phrases so
 * they work whether the call is Hindi- or English-first. Keep them brief —
 * the filler must finish before the real reply is ready (TTS audio is
 * appended to the same Twilio stream, so a long filler would overlap the
 * real answer).
 */

export const FILLER_PHRASES = [
  'Ek minute, main dekh raha hoon.',
  'Main kaam kar raha hoon, ek second.',
  'Thoda rukiye, main check kar raha hoon.',
  'Zara rukiye, main ise dekh raha hoon.',
];

/**
 * Unattended-filler phrases for when we are waiting on an external tool
 * (browser action, WhatsApp, outbound call, vision). Slightly longer is
 * fine here because the actual work is usually slower.
 */
export const TOOL_FILLER_PHRASES = [
  'Main website par kaam kar raha hoon, ek minute.',
  'Ek minute, main aapke kaam ko kar raha hoon.',
  'Zara si der, main wahan se details la raha hoon.',
  'Main abhi us par kaam kar raha hoon.',
];

/** Pick the next filler phrase round-robin so repeats sound natural. */
export function createFillerPicker(phrases = FILLER_PHRASES) {
  let index = 0;
  let lastAt = 0;

  return {
    /**
     * @returns {string|null} A filler phrase, or null if we emitted one too
     *   recently (throttle so we never spam the same phrase in a burst).
     */
    next(minGapMs = 4000) {
      const now = Date.now();
      if (now - lastAt < minGapMs) return null;
      const phrase = phrases[index];
      index = (index + 1) % phrases.length;
      lastAt = now;
      return phrase;
    },
  };
}
