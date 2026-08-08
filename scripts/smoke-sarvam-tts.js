#!/usr/bin/env node
/**
 * Minimal Sarvam TTS REST smoke test (one short phrase).
 * Avoids streaming WS to keep free-tier usage tiny.
 * Docs: https://docs.sarvam.ai/api-reference/text-to-speech/convert
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const apiKey = process.env.SARVAM_API_KEY;
if (!apiKey) {
  console.error('SARVAM_API_KEY missing');
  process.exit(1);
}

const res = await fetch('https://api.sarvam.ai/text-to-speech', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'API-Subscription-Key': apiKey,
  },
  body: JSON.stringify({
    text: 'Namaste, main Envoy hoon.',
    target_language_code: 'hi-IN',
    speaker: 'shubh',
    model: 'bulbul:v3',
    speech_sample_rate: 8000,
    output_audio_codec: 'mulaw',
  }),
});

const data = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error('Sarvam TTS failed', res.status, data);
  process.exit(1);
}

const b64 = data.audios?.[0] || data.audio;
if (!b64) {
  console.error('No audio in response', Object.keys(data));
  process.exit(1);
}

const outDir = path.join(process.cwd(), 'data', 'media');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'sarvam-smoke.mulaw');
fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
console.log('sarvam_ok', { bytes: fs.statSync(outPath).size, outPath, request_id: data.request_id });
