import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { attachMediaStream } from '../src/voice/media-stream.js';
import { getExpectedTwilioSignature } from 'twilio/lib/webhooks/webhooks.js';
import {
  findSafeHistoryCut,
  isTimeoutError,
  recoveryText,
  withTimeout,
} from '../src/orchestrator/prompt.js';
import { createFillerPicker, FILLER_PHRASES } from '../src/notify/tts-filler.js';

// ── Mocks (mirror test/media-stream.test.js) ──────────────────────────

function mockTwilioWs() {
  const ee = new EventEmitter();
  const sent = [];
  return {
    readyState: 1,
    sent,
    send(data) {
      sent.push(typeof data === 'string' ? JSON.parse(data) : data);
    },
    on(ev, fn) {
      ee.on(ev, fn);
    },
    emit(ev, ...args) {
      ee.emit(ev, ...args);
    },
  };
}

function makeSttFactory(instances) {
  return () => {
    const events = new EventEmitter();
    const stt = {
      events,
      connect() {
        events.emit('open');
      },
      sendAudio() {},
      close() {},
    };
    instances.stt.push(stt);
    return stt;
  };
}

function makeTtsFactory(instances, { delayOpenMs = 0, failOnSpeak = false } = {}) {
  return () => {
    const events = new EventEmitter();
    const tts = {
      events,
      connect() {
        if (delayOpenMs > 0) {
          setTimeout(() => events.emit('open'), delayOpenMs);
        } else {
          queueMicrotask(() => events.emit('open'));
        }
      },
      speak(text) {
        instances.lastSpeak = text;
        if (failOnSpeak) {
          events.emit('error', new Error('tts boom'));
          return;
        }
        const silence = Buffer.alloc(80, 0xff);
        queueMicrotask(() => {
          events.emit('audio', silence);
          events.emit('final');
        });
      },
      close() {},
    };
    return tts;
  };
}

function startCall(ws, bus, overrides = {}) {
  const instances = { stt: [], tts: [] };
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: makeSttFactory(instances),
      createTts: makeTtsFactory(instances, overrides.tts),
      handleTurn: overrides.handleTurn || (async () => 'ok'),
    },
    greetingText: null,
    flushDelayMs: 0,
    // These tests emit transcripts directly rather than feeding audio, so local
    // VAD never marks utterance boundaries; without this, back-to-back
    // utterances would be treated as trailing fragments of one another.
    trailingTranscriptMs: 0,
    ...(overrides.media || {}),
  });
  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ-RES',
      start: { callSid: 'CA-RES', customParameters: { from: '+91' } },
    })
  );
  if (bus) bus.instances = instances;
  return instances;
}

function emitUtterance(instances, text, language = 'en-IN') {
  const stt = instances.stt[instances.stt.length - 1];
  stt.events.emit('transcript', { transcript: text, language });
  stt.events.emit('end_speech');
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

// ── Filler-utterance smoke while the orchestrator is still thinking ───

test('resilience: filler phrase is sent to Twilio during a slow turn', async () => {
  const ws = mockTwilioWs();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const instances = startCall(ws, {}, {
    handleTurn: async () => {
      await gate;
      return 'final reply';
    },
    media: { fillerStartDelayMs: 15, fillerGapMs: 60 },
  });

  emitUtterance(instances, 'order milk please');
  await tick(120);

  // At least one media frame should have been sent for a filler phrase
  // (filler fires before the orchestrator resolves).
  const hadFillerAudio = ws.sent.some(
    (m) => m.event === 'media' && m.media?.payload
  );
  assert.equal(hadFillerAudio, true, 'expected filler audio before reply');

  release();
  await tick(120);
  const spokeFinal = ws.sent.some(
    (m) => m.event === 'media' && m.media?.payload
  );
  assert.equal(spokeFinal, true, 'expected reply audio after release');
});

// ── Recovery utterance on orchestrator failure ────────────────────────

test('resilience: failed turn speaks a recovery line instead of silence', async () => {
  const ws = mockTwilioWs();
  const instances = startCall(ws, {}, {
    handleTurn: async () => {
      throw new Error('llm is down');
    },
  });

  emitUtterance(instances, 'book a table');
  await tick(60);

  assert.ok(
    ws.sent.some((m) => m.event === 'media' && m.media?.payload),
    'recovery utterance should produce audio'
  );
});

// ── TTS error recovers the session state ──────────────────────────────

test('resilience: TTS error finishes the speaking state so later turns work', async () => {
  const ws = mockTwilioWs();
  let turns = 0;
  const instances = startCall(ws, {}, {
    handleTurn: async () => {
      turns += 1;
      return 'turn reply';
    },
    tts: { failOnSpeak: true },
  });

  // First turn: reply TTS errors. The media-stream must NOT stay 'speaking'.
  emitUtterance(instances, 'hello one');
  await tick(60);
  assert.equal(turns, 1);

  // Second turn must run immediately (would be deferred forever if the
  // session was still stuck in 'speaking').
  instances.stt[instances.stt.length - 1].events.emit('transcript', {
    transcript: 'hello two',
    language: 'en-IN',
  });
  instances.stt[instances.stt.length - 1].events.emit('end_speech');
  await tick(80);
  assert.equal(turns, 2, 'second turn must not be deferred after a TTS error');
});

// ── STT reconnect after unexpected close ──────────────────────────────

test('resilience: STT auto-reconnects after an unexpected provider close', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  const instances = startCall(ws, bus, {
    media: { sttReconnectBackoffMs: 5, sttReconnectMaxAttempts: 2 },
  });

  // Simulate provider-side close of the active STT socket.
  instances.stt[instances.stt.length - 1].events.emit('close', {
    code: 1006,
    reason: 'abnormal',
  });
  await tick(50);

  // A fresh STT instance should have been created and connected.
  assert.equal(
    instances.stt.length >= 2,
    true,
    `expected a reconnect, got ${instances.stt.length} stt instances`
  );
});

// ── withTimeout / isTimeoutError helpers ──────────────────────────────

test('resilience: withTimeout rejects with a recognisable error', async () => {
  const slow = new Promise(() => {});
  const err = await withTimeout(slow, 10, 'test').catch((e) => e);
  assert.equal(isTimeoutError(err), true);
  assert.ok(String(err.message).includes('test'));

  // Non-timeout errors pass through untouched.
  const boom = Promise.reject(new Error('other'));
  const err2 = await withTimeout(boom, 50, 'test').catch((e) => e);
  assert.equal(isTimeoutError(err2), false);
  assert.equal(err2.message, 'other');
});

// ── Recovery text helper ──────────────────────────────────────────────

test('resilience: recoveryText returns a spoken Hindi line', () => {
  assert.ok(recoveryText('apology').length > 0);
  assert.ok(recoveryText('timeout').length > 0);
  assert.ok(recoveryText('tool_error').length > 0);
});

// ── Filler picker throttles repeats ───────────────────────────────────

test('resilience: filler picker throttles and round-robins', () => {
  const picker = createFillerPicker(FILLER_PHRASES);
  const first = picker.next(0);
  assert.ok(first);
  // A large min gap throttles the very next call (still inside the gap).
  assert.equal(picker.next(5000), null, 'throttled within gap');
  // A zero gap means "no throttle" — it always returns the next phrase.
  assert.ok(picker.next(0), 'no-throttle call returns the next phrase');
  assert.notEqual(picker.next(0), null, 'round-robins to a later phrase');
});

// ── Safe history truncation ───────────────────────────────────────────

test('resilience: findSafeHistoryCut never splits a tool_use/tool_result pair', () => {
  const history = [
    { role: 'user', content: [{ type: 'text', text: 'u1' }] },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tu1', name: 'x' }],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1' }] },
    { role: 'user', content: [{ type: 'text', text: 'u2' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'a2' }] },
  ];

  // Preferred cut at 2 drops the tool_use at index 1 but keeps its
  // tool_result at index 2 → the helper must walk back to index 1.
  assert.equal(findSafeHistoryCut(history, 2), 1);
  // Cut at 3 drops the whole pair (both are before the cut) → already safe.
  assert.equal(findSafeHistoryCut(history, 3), 3);
  // A cut at index 1 is fine (tool_use + its result are both kept).
  assert.equal(findSafeHistoryCut(history, 1), 1);

  const geminiHistory = [
    { role: 'user', parts: [{ text: 'u1' }] },
    { role: 'model', parts: [{ functionCall: { name: 'x' } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'x' } }] },
    { role: 'user', parts: [{ text: 'u2' }] },
    { role: 'model', parts: [{ text: 'a2' }] },
  ];
  assert.equal(findSafeHistoryCut(geminiHistory, 2), 1);
  assert.equal(findSafeHistoryCut(geminiHistory, 3), 3);
  // Cut at the very end (keep everything) is always safe.
  assert.equal(findSafeHistoryCut(history, history.length), history.length);
});

// ── Twilio webhook signature (wire-level) ─────────────────────────────

test('resilience: Twilio signature validation accepts a correctly signed form post', async () => {
  const authToken = 'test_auth_token_123';
  const url = 'https://abc.ngrok-free.app/voice/inbound';
  const params = { From: '+9198', CallSid: 'CA1', To: '+15005550006' };
  const signature = getExpectedTwilioSignature(authToken, url, params);

  // ValidateRequest must accept the signature Twilio itself would generate.
  const { validateRequest } = await import('twilio/lib/webhooks/webhooks.js');
  assert.equal(validateRequest(authToken, signature, url, params), true);
  assert.equal(
    validateRequest(authToken, 'bad-signature', url, params),
    false
  );
});
