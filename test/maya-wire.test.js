import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConnectUrl,
  buildStartMessage,
  buildTextMessage,
  buildCancelMessage,
  downsample24kTo8k,
  mapLanguageCode,
} from '../src/maya/wire.js';

// ── URL ────────────────────────────────────────────────────────────────

test('maya wire: connect URL is the documented WSS endpoint', () => {
  const url = buildConnectUrl();
  assert.equal(url, 'wss://tts.mayaresearch.ai/v1/tts/stream');
});

// ── Start message ──────────────────────────────────────────────────────

test('maya wire: start message has v2:true (required by Maya v2 protocol)', () => {
  const msg = buildStartMessage({ voice: 'Ananya', language: 'hi-IN' });
  assert.equal(msg.type, 'start');
  assert.equal(msg.v2, true, 'v2:true is mandatory — without it you get v1 frames with no context_id or end');
  assert.equal(msg.voice, 'Ananya');
  assert.equal(msg.language, 'hi');
});

test('maya wire: start message maps BCP-47 language codes to Maya short codes', () => {
  const hiMsg = buildStartMessage({ language: 'hi-IN' });
  assert.equal(hiMsg.language, 'hi');
  const enMsg = buildStartMessage({ language: 'en-IN' });
  assert.equal(enMsg.language, 'en');
  const taMsg = buildStartMessage({ language: 'ta-IN' });
  assert.equal(taMsg.language, 'ta');
});

test('maya wire: voice names are case-sensitive per docs', () => {
  const msg = buildStartMessage({ voice: 'Arjun' });
  assert.equal(msg.voice, 'Arjun', 'must be "Arjun" not "arjun"');
});

// ── Text message ───────────────────────────────────────────────────────

test('maya wire: text message has context_id and continue flag', () => {
  const msg = buildTextMessage({ contextId: 't1', text: 'Hello', isFinal: true });
  assert.equal(msg.type, 'text');
  assert.equal(msg.context_id, 't1');
  assert.equal(msg.text, 'Hello');
  assert.equal(msg.continue, false, 'isFinal=true means continue=false to close the turn');
});

test('maya wire: text message with isFinal=false sets continue=true', () => {
  const msg = buildTextMessage({ contextId: 't2', text: 'More to say', isFinal: false });
  assert.equal(msg.continue, true);
});

test('maya wire: text is capped at 5000 chars', () => {
  const msg = buildTextMessage({ contextId: 't1', text: 'x'.repeat(6000), isFinal: true });
  assert.equal(msg.text.length, 5000);
});

// ── Cancel message ─────────────────────────────────────────────────────

test('maya wire: cancel message has context_id for barge-in', () => {
  const msg = buildCancelMessage('t42');
  assert.equal(msg.type, 'cancel');
  assert.equal(msg.context_id, 't42');
});

// ── Language mapping ───────────────────────────────────────────────────

test('maya wire: mapLanguageCode handles all 11 Maya languages', () => {
  assert.equal(mapLanguageCode('hi-IN'), 'hi');
  assert.equal(mapLanguageCode('en-IN'), 'en');
  assert.equal(mapLanguageCode('bn-IN'), 'bn');
  assert.equal(mapLanguageCode('gu-IN'), 'gu');
  assert.equal(mapLanguageCode('kn-IN'), 'kn');
  assert.equal(mapLanguageCode('ml-IN'), 'ml');
  assert.equal(mapLanguageCode('mr-IN'), 'mr');
  assert.equal(mapLanguageCode('or-IN'), 'or');
  assert.equal(mapLanguageCode('pa-IN'), 'pa');
  assert.equal(mapLanguageCode('ta-IN'), 'ta');
  assert.equal(mapLanguageCode('te-IN'), 'te');
});

test('maya wire: mapLanguageCode falls back to prefix for unknown codes', () => {
  assert.equal(mapLanguageCode('hi'), 'hi');
  assert.equal(mapLanguageCode('en-US'), 'en');
  assert.equal(mapLanguageCode(null), 'hi');
  assert.equal(mapLanguageCode(undefined), 'hi');
});

// ── Downsampling ───────────────────────────────────────────────────────

test('maya wire: downsample24kTo8k is exactly 3:1 ratio', () => {
  // 6 samples at 24kHz = 12 bytes → 2 samples at 8kHz = 4 bytes
  const src = Buffer.alloc(12);
  src.writeInt16LE(100, 0);   // sample 0 → kept
  src.writeInt16LE(200, 2);   // sample 1 → dropped
  src.writeInt16LE(300, 4);   // sample 2 → dropped
  src.writeInt16LE(400, 6);   // sample 3 → kept
  src.writeInt16LE(500, 8);   // sample 4 → dropped
  src.writeInt16LE(600, 10);  // sample 5 → dropped
  const out = downsample24kTo8k(src);
  assert.equal(out.length, 4, '12 bytes in → 4 bytes out (3:1)');
  assert.equal(out.readInt16LE(0), 100, 'first sample preserved');
  assert.equal(out.readInt16LE(2), 400, 'fourth sample preserved (3rd in output)');
});

test('maya wire: downsample handles empty buffer', () => {
  const out = downsample24kTo8k(Buffer.alloc(0));
  assert.equal(out.length, 0);
});

test('maya wire: downsample handles buffer not divisible by 6', () => {
  // 9 samples = 18 bytes → only 3 complete groups of 3 → 3 output samples = 6 bytes
  const src = Buffer.alloc(18);
  for (let i = 0; i < 9; i++) src.writeInt16LE((i + 1) * 10, i * 2);
  const out = downsample24kTo8k(src);
  assert.equal(out.length, 6);
  assert.equal(out.readInt16LE(0), 10);
  assert.equal(out.readInt16LE(2), 40);
  assert.equal(out.readInt16LE(4), 70);
});
