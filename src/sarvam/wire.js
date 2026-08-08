/**
 * Sarvam wire payloads — locked to live API validation (scraped 2026-08-06).
 *
 * Auth (REST + WS): header `Api-Subscription-Key` (also accepts
 * `api-subscription-key` / `API-Subscription-Key` — HTTP is case-insensitive).
 * Docs: https://docs.sarvam.ai/api-reference/speech-to-text/transcribe/ws
 *
 * STT AudioData.encoding enum is ONLY `audio/wav` (OpenAPI). Raw PCM via
 * `input_audio_codec=pcm_s16le` is documented, but the message body still
 * requires encoding=audio/wav — so we wrap PCM in a WAV container.
 * AudioData.sample_rate does NOT allow 8000 (only 16000/22050/24000); 8 kHz
 * telephony is upsampled to 16 kHz before send.
 *
 * TTS: bulbul:v3 rejects pitch/loudness; pace ∈ [0.5, 2.0].
 * `min_buffer_size: 20` returns 422 — use ≥50. `speech_sample_rate` must be a
 * number when combined with buffer fields.
 */

/** Upsample 8 kHz PCM16 mono → 16 kHz by sample duplication (telephony→STT). */
export function upsamplePcm16x2(pcm8) {
  const src = Buffer.from(pcm8);
  const out = Buffer.alloc(src.length * 2);
  for (let i = 0; i < src.length; i += 2) {
    out[i * 2] = src[i];
    out[i * 2 + 1] = src[i + 1];
    out[i * 2 + 2] = src[i];
    out[i * 2 + 3] = src[i + 1];
  }
  return out;
}

/** Wrap PCM16 LE mono in a minimal WAV header (Sarvam encoding=audio/wav). */
export function pcm16ToWavBuffer(pcm16, sampleRate = 16000) {
  const pcm = Buffer.from(pcm16);
  const buf = Buffer.alloc(44 + pcm.length);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + pcm.length, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // audio format = PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(pcm.length, 40);
  pcm.copy(buf, 44);
  return buf;
}

export function buildSttConnectUrl({
  baseUrl = 'wss://api.sarvam.ai/speech-to-text/ws',
  languageCode = 'unknown',
  sampleRate = 16000,
  model = 'saaras:v3',
  mode = 'transcribe',
} = {}) {
  // Verified against Sarvam docs (2026-08-06): query param is `language_code`
  // (underscore), NOT `language-code` (hyphen). Using hyphen silently ignores
  // the value and breaks auto-detect + language pinning.
  const params = new URLSearchParams({
    language_code: languageCode,
    model,
    mode,
    sample_rate: String(sampleRate),
    input_audio_codec: 'wav',
    with_vad: 'true',
    high_vad_sensitivity: 'true',
  });
  return `${baseUrl}?${params.toString()}`;
}

/**
 * Nested audio frame per OpenAPI `speechToTextStreaming_audioMessage`.
 * @param {Buffer} pcm16At8k  Twilio-decoded PCM16 @ 8 kHz
 */
export function buildSttAudioMessage(pcm16At8k, telephonyRate = 8000) {
  const pcm16 =
    telephonyRate === 8000 ? upsamplePcm16x2(pcm16At8k) : Buffer.from(pcm16At8k);
  const sampleRate = telephonyRate === 8000 ? 16000 : telephonyRate;
  const wav = pcm16ToWavBuffer(pcm16, sampleRate);
  return {
    audio: {
      data: wav.toString('base64'),
      sample_rate: sampleRate,
      encoding: 'audio/wav',
    },
  };
}

export function buildTtsConnectUrl({
  baseUrl = 'wss://api.sarvam.ai/text-to-speech/ws',
  model = 'bulbul:v3',
  sendCompletionEvent = true,
} = {}) {
  const params = new URLSearchParams({
    model,
    send_completion_event: String(sendCompletionEvent),
  });
  return `${baseUrl}?${params.toString()}`;
}

/**
 * TTS config — telephony-matched mulaw/8000.
 * Do NOT send pitch/loudness with bulbul:v3 (unsupported per model docs).
 */
export function buildTtsConfigMessage({
  languageCode = 'hi-IN',
  speaker = 'shubh',
  sampleRate = 8000,
  pace = 1.0,
} = {}) {
  if (pace < 0.5 || pace > 2.0) {
    throw new Error('bulbul:v3 pace must be in [0.5, 2.0]');
  }
  // Verified against Sarvam TTS docs (2026-08-06): key is `target_language_code`,
  // NOT `language_code`. Wrong key silently uses default language.
  // `speech_sample_rate` must be a number (integer Hz). mulaw codec confirmed
  // supported. min_buffer_size ≥ 50 (< 50 returns 422). pace ∈ [0.5, 2.0].
  // pitch/loudness are NOT supported by bulbul:v3 — do not add them.
  return {
    type: 'config',
    data: {
      target_language_code: languageCode,
      speaker,
      pace,
      min_buffer_size: 50,
      max_chunk_length: 200,
      output_audio_codec: 'mulaw',
      speech_sample_rate: Number(sampleRate),
    },
  };
}

export function buildTtsTextMessage(text) {
  return {
    type: 'text',
    data: { text: String(text).slice(0, 2500) },
  };
}

export function buildTtsFlushMessage() {
  return { type: 'flush' };
}
