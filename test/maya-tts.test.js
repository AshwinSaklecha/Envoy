import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMayaTts } from '../src/maya/tts.js';
import { muLawDecodeSample } from '../src/audio/mulaw.js';

/**
 * Mock WebSocket that simulates the Maya v2 WebSocket protocol.
 * Captures sent messages and lets the test push server frames.
 */
function createMockWs() {
  const ee = new EventEmitter();
  const sentMessages = [];
  let readyState = 0; // CONNECTING
  const ws = {
    get readyState() { return readyState; },
    sent: sentMessages,
    send(data) {
      sentMessages.push(JSON.parse(data));
    },
    close() {
      readyState = 3;
    },
    on(ev, fn) { ee.on(ev, fn); },
    // Test helpers
    simulateOpen() {
      readyState = 1; // OPEN
      ee.emit('open');
    },
    simulateMessage(obj) {
      ee.emit('message', JSON.stringify(obj));
    },
    simulateClose(code = 1000, reason = '') {
      readyState = 3;
      ee.emit('close', code, reason);
    },
    simulateError(err) {
      ee.emit('error', err);
    },
  };
  // Make readyState constants available
  ws.constructor = { OPEN: 1 };
  return ws;
}

function createMockWsClass() {
  let lastWs;
  const WsMock = function (url, opts) {
    const ws = createMockWs();
    ws._url = url;
    ws._opts = opts;
    lastWs = ws;
    return ws;
  };
  WsMock.OPEN = 1;
  WsMock.getLastWs = () => lastWs;
  return WsMock;
}

// ── Connection flow ────────────────────────────────────────────────────

test('maya tts: connect sends start with v2:true then emits open on metadata', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({
    apiKey: 'maya_test_key',
    languageCode: 'hi-IN',
    voice: 'Ananya',
    WebSocketImpl: WsMock,
  });

  const events = [];
  tts.events.on('open', () => events.push('open'));

  tts.connect();
  const ws = WsMock.getLastWs();

  // Verify auth header
  assert.equal(ws._opts.headers.Authorization, 'Bearer maya_test_key');
  // Verify URL
  assert.equal(ws._url, 'wss://tts.mayaresearch.ai/v1/tts/stream');

  // Simulate connection open
  ws.simulateOpen();

  // Should have sent start message
  assert.equal(ws.sent.length, 1);
  const startMsg = ws.sent[0];
  assert.equal(startMsg.type, 'start');
  assert.equal(startMsg.v2, true);
  assert.equal(startMsg.voice, 'Ananya');
  assert.equal(startMsg.language, 'hi');

  // 'open' event should NOT fire yet — need metadata first
  assert.equal(events.length, 0);

  // Simulate metadata response
  ws.simulateMessage({
    type: 'metadata',
    sample_rate: 24000,
    channels: 1,
    encoding: 'pcm_s16le',
  });

  assert.equal(events.length, 1, 'open fires after metadata');
  assert.equal(tts.configured, true);
});

// ── Speak + audio ──────────────────────────────────────────────────────

test('maya tts: speak sends text with context_id and continue:false', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({
    apiKey: 'key',
    WebSocketImpl: WsMock,
  });

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });

  tts.speak('नमस्ते, कैसे हैं आप?');

  assert.equal(ws.sent.length, 2); // start + text
  const textMsg = ws.sent[1];
  assert.equal(textMsg.type, 'text');
  assert.equal(textMsg.context_id, 't1');
  assert.equal(textMsg.text, 'नमस्ते, कैसे हैं आप?');
  assert.equal(textMsg.continue, false);
});

test('maya tts: audio frames are decoded from base64, downsampled 24k→8k, and converted to mulaw', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({
    apiKey: 'key',
    WebSocketImpl: WsMock,
  });

  const audioChunks = [];
  tts.events.on('audio', (buf) => audioChunks.push(buf));

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });
  tts.speak('test');

  // Create 24kHz PCM16 audio: 30 samples = 60 bytes → 10 samples at 8kHz → 10 mulaw bytes
  const pcm24k = Buffer.alloc(60);
  for (let i = 0; i < 30; i++) {
    pcm24k.writeInt16LE(Math.floor(Math.sin(i * 0.5) * 1000), i * 2);
  }

  ws.simulateMessage({
    type: 'audio',
    context_id: 't1',
    audio: pcm24k.toString('base64'),
  });

  assert.equal(audioChunks.length, 1);
  // 30 samples at 24kHz → 10 samples at 8kHz → 10 bytes of mulaw
  assert.equal(audioChunks[0].length, 10);
  // Verify it's valid mulaw (every byte is 0-255, and decodes to a reasonable PCM value)
  for (let i = 0; i < audioChunks[0].length; i++) {
    const pcmVal = muLawDecodeSample(audioChunks[0][i]);
    assert.ok(pcmVal >= -32768 && pcmVal <= 32767, `mulaw sample ${i} decodes to valid PCM`);
  }
});

test('maya tts: audio frames for wrong context_id are ignored', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  const audioChunks = [];
  tts.events.on('audio', (buf) => audioChunks.push(buf));

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });
  tts.speak('test');

  // Audio with wrong context_id
  const pcm = Buffer.alloc(60);
  ws.simulateMessage({ type: 'audio', context_id: 'wrong', audio: pcm.toString('base64') });

  assert.equal(audioChunks.length, 0, 'audio from stale context_id must be dropped');
});

// ── End / final ────────────────────────────────────────────────────────

test('maya tts: end frame emits final event', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  const events = [];
  tts.events.on('final', () => events.push('final'));

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });
  tts.speak('hello');

  ws.simulateMessage({ type: 'end', context_id: 't1' });
  assert.equal(events.length, 1);
});

test('maya tts: end frame for wrong context_id is ignored', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  const events = [];
  tts.events.on('final', () => events.push('final'));

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });
  tts.speak('hello');

  ws.simulateMessage({ type: 'end', context_id: 'old' });
  assert.equal(events.length, 0, 'end for wrong context must not emit final');
});

// ── Barge-in / cancel ──────────────────────────────────────────────────

test('maya tts: close sends cancel for active turn then closes socket', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });
  tts.speak('something');

  tts.close();

  // Should have sent: start, text, cancel
  assert.equal(ws.sent.length, 3);
  const cancelMsg = ws.sent[2];
  assert.equal(cancelMsg.type, 'cancel');
  assert.equal(cancelMsg.context_id, 't1');
  assert.equal(tts.configured, false);
});

test('maya tts: close without active turn does not send cancel', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });

  tts.close();

  // Only start was sent, no cancel
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].type, 'start');
});

// ── Error handling ─────────────────────────────────────────────────────

test('maya tts: server error frame emits error event', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  const errors = [];
  tts.events.on('error', (err) => errors.push(err));

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });

  ws.simulateMessage({ type: 'error', message: 'rate limit exceeded' });
  assert.equal(errors.length, 1);
  assert.ok(errors[0].message.includes('rate limit'));
});

test('maya tts: throws when MAYA_API_KEY is missing', () => {
  assert.throws(
    () => createMayaTts({ apiKey: '' }),
    /MAYA_API_KEY required/
  );
  assert.throws(
    () => createMayaTts({}),
    /MAYA_API_KEY required/
  );
});

// ── Turn counter increments ────────────────────────────────────────────

test('maya tts: each speak() gets a unique context_id', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });

  tts.speak('first');
  ws.simulateMessage({ type: 'end', context_id: 't1' });
  tts.speak('second');

  const textMsgs = ws.sent.filter(m => m.type === 'text');
  assert.equal(textMsgs[0].context_id, 't1');
  assert.equal(textMsgs[1].context_id, 't2');
});

// ── Ping ───────────────────────────────────────────────────────────────

test('maya tts: ping sends keepalive', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({ apiKey: 'key', WebSocketImpl: WsMock });

  tts.connect();
  const ws = WsMock.getLastWs();
  ws.simulateOpen();
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000 });

  tts.ping();
  const pings = ws.sent.filter(m => m.type === 'ping');
  assert.equal(pings.length, 1);
});

// ── Full voice flow simulation ─────────────────────────────────────────

test('maya tts: full turn produces valid mulaw audio from 24kHz PCM input', () => {
  const WsMock = createMockWsClass();
  const tts = createMayaTts({
    apiKey: 'maya_hk_live_test',
    languageCode: 'hi-IN',
    voice: 'Ananya',
    WebSocketImpl: WsMock,
  });

  const audioOut = [];
  let gotFinal = false;
  tts.events.on('audio', (buf) => audioOut.push(buf));
  tts.events.on('final', () => { gotFinal = true; });

  tts.connect();
  const ws = WsMock.getLastWs();

  // 1. Socket opens → start sent
  ws.simulateOpen();
  assert.equal(ws.sent[0].type, 'start');
  assert.equal(ws.sent[0].v2, true);

  // 2. Metadata → configured
  ws.simulateMessage({ type: 'metadata', sample_rate: 24000, channels: 1, encoding: 'pcm_s16le' });
  assert.equal(tts.configured, true);

  // 3. Speak
  tts.speak('आपका ऑर्डर कल पहुँच जाएगा।');
  assert.equal(ws.sent[1].type, 'text');

  // 4. Multiple audio chunks arrive (simulating streaming)
  for (let chunk = 0; chunk < 5; chunk++) {
    const pcm24k = Buffer.alloc(300); // 150 samples at 24kHz
    for (let i = 0; i < 150; i++) {
      pcm24k.writeInt16LE(Math.floor(Math.sin(i * 0.3 + chunk) * 2000), i * 2);
    }
    ws.simulateMessage({ type: 'audio', context_id: 't1', audio: pcm24k.toString('base64') });
  }

  assert.equal(audioOut.length, 5, 'should receive 5 mulaw chunks');
  // Each chunk: 150 src samples → 50 at 8kHz → 50 mulaw bytes
  for (const buf of audioOut) {
    assert.equal(buf.length, 50);
  }

  // 5. End
  ws.simulateMessage({ type: 'end', context_id: 't1' });
  assert.ok(gotFinal, 'should emit final on end');
});
