/**
 * Maya Research TTS wire helpers.
 *
 * Verified against docs.mayaresearch.ai (2026-08-08):
 *   WSS endpoint: wss://tts.mayaresearch.ai/v1/tts/stream
 *   Auth:         Authorization: Bearer <key>
 *   Protocol:     JSON frames (v2)
 *
 * Audio: 24 kHz PCM16 LE mono, base64-encoded in {"type":"audio","audio":"..."}
 * Twilio needs 8 kHz mulaw. Pipeline:
 *   Maya 24 kHz PCM16 → downsample 3:1 → 8 kHz PCM16 → mulaw encode
 */

const MAYA_WSS_URL = 'wss://tts.mayaresearch.ai/v1/tts/stream';

const LANG_MAP = {
  'hi-IN': 'hi', 'en-IN': 'en', 'en-US': 'en',
  'te-IN': 'te', 'ta-IN': 'ta', 'bn-IN': 'bn',
  'mr-IN': 'mr', 'kn-IN': 'kn', 'ml-IN': 'ml',
  'gu-IN': 'gu', 'pa-IN': 'pa', 'or-IN': 'or',
};

export function mapLanguageCode(bcp47) {
  if (!bcp47) return 'hi';
  return LANG_MAP[bcp47] || bcp47.split('-')[0] || 'hi';
}

export function buildConnectUrl() {
  return MAYA_WSS_URL;
}

/** First frame — required to have v2:true. model is sticky per connection. */
export function buildStartMessage({ voice = 'Ananya', language = 'hi' } = {}) {
  return {
    type: 'start',
    v2: true,
    voice,
    language: mapLanguageCode(language),
  };
}

/**
 * Text frame. One per sentence. Set continue:false on the last sentence
 * of a turn to close it and receive an `end` frame.
 */
export function buildTextMessage({ contextId, text, isFinal = true }) {
  return {
    type: 'text',
    context_id: contextId,
    text: String(text).slice(0, 5000),
    continue: !isFinal,
  };
}

/** Barge-in: cancel the current turn. Server replies with `cancelled`. */
export function buildCancelMessage(contextId) {
  return { type: 'cancel', context_id: contextId };
}

/**
 * Downsample 24 kHz PCM16 LE mono → 8 kHz PCM16 LE mono (3:1 ratio).
 * Simple pick-every-3rd-sample — sufficient for telephony voice.
 */
export function downsample24kTo8k(pcm24kBuf) {
  const srcSamples = Math.floor(pcm24kBuf.length / 2);
  const dstSamples = Math.floor(srcSamples / 3);
  const out = Buffer.allocUnsafe(dstSamples * 2);
  for (let i = 0; i < dstSamples; i++) {
    out.writeInt16LE(pcm24kBuf.readInt16LE(i * 3 * 2), i * 2);
  }
  return out;
}
