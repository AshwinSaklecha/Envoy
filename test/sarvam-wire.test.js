import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSttAudioMessage,
  buildSttConnectUrl,
  buildTtsConfigMessage,
  buildTtsConnectUrl,
  buildTtsTextMessage,
  pcm16ToWavBuffer,
  upsamplePcm16x2,
} from '../src/sarvam/wire.js';

test('sarvam wire: STT URL uses correct param names per docs (2026-08-06)', () => {
  const url = buildSttConnectUrl({ languageCode: 'unknown', sampleRate: 16000 });
  assert.ok(url.startsWith('wss://api.sarvam.ai/speech-to-text/ws?'));
  // Sarvam docs: query param is `language_code` (underscore), NOT `language-code` (hyphen).
  assert.ok(url.includes('language_code=unknown'), `expected language_code in: ${url}`);
  assert.ok(!url.includes('language-code'), 'must not use hyphen form — it is silently ignored');
  assert.ok(url.includes('sample_rate=16000'));
  assert.ok(url.includes('input_audio_codec=wav'));
  // Sarvam docs: `with_vad` (not `vad_signals`); `flush_signal` does not exist.
  assert.ok(url.includes('with_vad=true'), `expected with_vad in: ${url}`);
  assert.ok(!url.includes('vad_signals'), 'vad_signals is not a real Sarvam param');
  assert.ok(!url.includes('flush_signal'), 'flush_signal is not a real Sarvam param');
  assert.ok(url.includes('model=saaras%3Av3') || url.includes('model=saaras:v3'));
});

test('sarvam wire: STT audio message is WAV @16k with encoding audio/wav', () => {
  const pcm8 = Buffer.from([0x00, 0x01, 0x02, 0x03]);
  const msg = buildSttAudioMessage(pcm8, 8000);
  assert.equal(msg.audio.encoding, 'audio/wav');
  assert.equal(msg.audio.sample_rate, 16000);
  const wav = Buffer.from(msg.audio.data, 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  // Upsampled PCM is 2x bytes; WAV = 44 + that.
  assert.equal(wav.length, 44 + upsamplePcm16x2(pcm8).length);
  assert.deepEqual(pcm16ToWavBuffer(upsamplePcm16x2(pcm8), 16000), wav);
});

test('sarvam wire: TTS config is mulaw/8000 with correct field names', () => {
  const cfg = buildTtsConfigMessage({ languageCode: 'hi-IN', speaker: 'shubh' });
  assert.equal(cfg.type, 'config');
  assert.equal(cfg.data.output_audio_codec, 'mulaw');
  assert.equal(cfg.data.speech_sample_rate, 8000);
  assert.equal(typeof cfg.data.speech_sample_rate, 'number');
  assert.ok(cfg.data.min_buffer_size >= 50);
  assert.equal(cfg.data.speaker, 'shubh');
  // Sarvam docs: key must be `target_language_code`, NOT `language_code`.
  assert.equal(cfg.data.target_language_code, 'hi-IN', 'TTS config must use target_language_code');
  assert.ok(!('language_code' in cfg.data), 'must not use language_code — wrong key, silently uses default');
  assert.ok(!('pitch' in cfg.data));
  assert.ok(!('loudness' in cfg.data));
  assert.ok(cfg.data.pace >= 0.5 && cfg.data.pace <= 2.0);
});

test('sarvam wire: TTS rejects pace outside bulbul:v3 range', () => {
  assert.throws(() => buildTtsConfigMessage({ pace: 0.2 }));
  assert.throws(() => buildTtsConfigMessage({ pace: 3.0 }));
});

test('sarvam wire: TTS connect URL pins bulbul:v3 + completion event', () => {
  const url = buildTtsConnectUrl();
  assert.ok(url.startsWith('wss://api.sarvam.ai/text-to-speech/ws?'));
  assert.ok(url.includes('model=bulbul'));
  assert.ok(url.includes('send_completion_event=true'));
});

test('sarvam wire: TTS text is capped at 2500 chars', () => {
  const msg = buildTtsTextMessage('x'.repeat(3000));
  assert.equal(msg.type, 'text');
  assert.equal(msg.data.text.length, 2500);
});
