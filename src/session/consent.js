/**
 * Per-call consent gate (implementation.md Consent flow).
 *
 * Web actions must not execute a final submit until consent=true is recorded
 * for that session. This is an in-memory map keyed by session id (Twilio
 * CallSid / our own UUID) — not durable, by design: consent is per-call.
 */

export function createConsentStore() {
  /** @type {Map<string, { granted: boolean, at: string, summary?: string }>} */
  const store = new Map();

  return {
    grant(sessionId, summary = null) {
      if (!sessionId) throw new Error('sessionId required to grant consent');
      store.set(sessionId, {
        granted: true,
        at: new Date().toISOString(),
        summary: summary ?? undefined,
      });
      return store.get(sessionId);
    },

    revoke(sessionId) {
      store.delete(sessionId);
    },

    hasConsent(sessionId) {
      return Boolean(store.get(sessionId)?.granted);
    },

    get(sessionId) {
      return store.get(sessionId) ?? null;
    },

    /** Require consent or throw a clear, tool-safe error. */
    require(sessionId) {
      if (!this.hasConsent(sessionId)) {
        throw new Error(
          'Consent not granted for this session. Ask the caller "Shall I submit? Say yes." and call record_consent first.'
        );
      }
    },

    clear() {
      store.clear();
    },
  };
}
