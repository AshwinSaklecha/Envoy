/**
 * Per-call voice session state.
 *
 * States:
 *   idle       — connected, waiting for first speech
 *   listening  — user is speaking (after START_SPEECH)
 *   thinking   — turn ended; waiting on Claude
 *   speaking   — TTS audio playing to Twilio
 *   closed     — stream ended
 */

export const VOICE_STATES = Object.freeze([
  'idle',
  'listening',
  'thinking',
  'speaking',
  'closed',
]);

export function createCallSession({
  callSid,
  streamSid,
  from,
  to,
  language = 'hi-IN',
  direction = 'inbound',
  reason = '',
}) {
  let state = 'idle';
  /** @type {string[]} */
  const transcriptBuffer = [];
  let speakingGeneration = 0; // bump on barge-in to discard in-flight TTS

  const listeners = new Set();

  function setState(next) {
    if (!VOICE_STATES.includes(next)) {
      throw new Error(`Unknown voice state: ${next}`);
    }
    if (state === 'closed' && next !== 'closed') {
      throw new Error('Cannot leave closed state');
    }
    const prev = state;
    state = next;
    for (const fn of listeners) fn({ prev, next, session: api });
  }

  const api = {
    callSid,
    streamSid,
    from,
    to,
    language,
    direction,
    reason,

    get state() {
      return state;
    },

    get speakingGeneration() {
      return speakingGeneration;
    },

    onState(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    onStartSpeech() {
      const wasSpeaking = state === 'speaking';
      if (wasSpeaking) {
        speakingGeneration += 1;
      }
      if (state !== 'closed') setState('listening');
      return { bargedIn: wasSpeaking };
    },

    onEndSpeech() {
      if (state === 'listening' || state === 'idle') {
        setState('thinking');
      }
    },

    beginSpeaking() {
      if (state === 'closed') {
        throw new Error('Cannot leave closed state');
      }
      setState('speaking');
      return speakingGeneration;
    },

    finishSpeaking(generation) {
      // Ignore stale TTS completions after barge-in.
      if (generation !== speakingGeneration) return false;
      if (state === 'speaking') setState('idle');
      return true;
    },

    pushTranscript(text) {
      if (text && text.trim()) transcriptBuffer.push(text.trim());
    },

    takeTranscript() {
      const text = transcriptBuffer.join(' ').trim();
      transcriptBuffer.length = 0;
      return text;
    },

    peekTranscript() {
      return transcriptBuffer.join(' ').trim();
    },

    setLanguage(code) {
      this.language = code;
    },

    close() {
      setState('closed');
    },
  };

  return api;
}
