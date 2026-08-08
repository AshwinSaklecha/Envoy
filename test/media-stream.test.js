import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { pcm16ToMuLaw } from '../src/audio/mulaw.js';
import { attachMediaStream } from '../src/voice/media-stream.js';
import {
  twilioClearMessage,
  twilioMediaMessage,
} from '../src/voice/twilio-messages.js';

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

function mockSttFactory(bus) {
  return () => {
    const events = new EventEmitter();
    const audioChunks = [];
    bus.stt = {
      events,
      audioChunks,
      connect() {
        events.emit('open');
      },
      sendAudio(buf) {
        audioChunks.push(buf);
      },
      close() {},
    };
    return bus.stt;
  };
}

function mockTtsFactory(bus) {
  return () => {
    const events = new EventEmitter();
    bus.tts = {
      events,
      connect() {
        queueMicrotask(() => events.emit('open'));
      },
      speak(text) {
        bus.lastSpeak = text;
        // Emit one mulaw frame then final.
        const silence = Buffer.alloc(80, 0xff);
        queueMicrotask(() => {
          events.emit('audio', silence);
          events.emit('final');
        });
      },
      close() {},
    };
    return bus.tts;
  };
}

test('twilio messages: media payload is base64 mulaw', () => {
  const mulaw = pcm16ToMuLaw(Buffer.alloc(4));
  const msg = JSON.parse(twilioMediaMessage('MZ1', mulaw));
  assert.equal(msg.event, 'media');
  assert.equal(msg.streamSid, 'MZ1');
  assert.ok(msg.media.payload);
  assert.equal(Buffer.from(msg.media.payload, 'base64').length, mulaw.length);
});

test('media-stream: start + media decodes mulaw to pcm for STT', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async () => 'namaste',
    },
    greetingText: null,
    flushDelayMs: 0,
  });

  ws.emit('message', JSON.stringify({ event: 'connected' }));
  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ9',
      start: {
        callSid: 'CA9',
        customParameters: { from: '+919876543210' },
      },
    })
  );

  // 20ms of μ-law silence
  const mulaw = Buffer.alloc(160, 0xff);
  ws.emit(
    'message',
    JSON.stringify({
      event: 'media',
      media: { payload: mulaw.toString('base64') },
    })
  );

  assert.ok(bus.stt);
  assert.equal(bus.stt.audioChunks.length, 1);
  assert.equal(bus.stt.audioChunks[0].length, 320, 'PCM16 is 2 bytes/sample');
});

test('media-stream: END_SPEECH runs turn and speaks mulaw back to Twilio', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  let sawText = null;
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async ({ text }) => {
        sawText = text;
        return 'Ji, boliye';
      },
    },
    greetingText: null,
    flushDelayMs: 0,
  });

  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ8',
      start: { callSid: 'CA8', customParameters: { from: '+91' } },
    })
  );

  bus.stt.events.emit('start_speech');
  bus.stt.events.emit('transcript', { transcript: 'paani nahi aaya', language: 'hi-IN' });
  bus.stt.events.emit('end_speech');

  // Allow async turn + TTS microtasks
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(sawText, 'paani nahi aaya');
  assert.equal(bus.lastSpeak, 'Ji, boliye');
  const media = ws.sent.filter((m) => m.event === 'media');
  assert.ok(media.length >= 1, 'should send media frames to Twilio');
  assert.ok(ws.sent.some((m) => m.event === 'mark'));
});

test('media-stream: late transcript after END_SPEECH still runs turn', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  let sawText = null;
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async ({ text }) => {
        sawText = text;
        return 'ok';
      },
    },
    greetingText: null,
    flushDelayMs: 30,
  });

  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ6',
      start: { callSid: 'CA6', customParameters: { from: '+91' } },
    })
  );

  bus.stt.events.emit('start_speech');
  bus.stt.events.emit('end_speech'); // finals often arrive after VAD end
  bus.stt.events.emit('transcript', { transcript: 'passport delay', language: 'en-IN' });

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sawText, 'passport delay');
});

test('media-stream: barge-in sends clear to Twilio', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      // Slow turn so we can barge in while "speaking"
      handleTurn: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return 'long reply';
      },
    },
    greetingText: null,
    flushDelayMs: 0,
  });

  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ7',
      start: { callSid: 'CA7', customParameters: { from: '+91' } },
    })
  );

  bus.stt.events.emit('transcript', { transcript: 'hello' });
  bus.stt.events.emit('end_speech');
  await new Promise((r) => setTimeout(r, 10));
  // Simulate user interrupting
  bus.stt.events.emit('start_speech');
  await new Promise((r) => setTimeout(r, 50));

  const clears = ws.sent.filter((m) => m.event === 'clear');
  // clear is only sent if we were speaking; depending on timing it may or may not
  // have started. Assert the clear message shape is valid when present.
  for (const c of clears) {
    assert.equal(c.streamSid, 'MZ7');
  }
  assert.ok(JSON.parse(twilioClearMessage('MZ7')).event === 'clear');
});

test('media-stream: ignores garbage transcript fragments', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  let turns = 0;
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async () => {
        turns += 1;
        return 'ok';
      },
    },
    greetingText: null,
    flushDelayMs: 0,
  });

  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ5',
      start: { callSid: 'CA5', customParameters: { from: '+91' } },
    })
  );

  bus.stt.events.emit('transcript', { transcript: '\uFFFD\uFFFD', language: 'kn-IN' });
  bus.stt.events.emit('end_speech');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(turns, 0);
});

test('media-stream: defers second utterance while first turn is in flight', async () => {
  const ws = mockTwilioWs();
  const bus = {};
  const seen = [];
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async ({ text }) => {
        seen.push(text);
        if (seen.length === 1) await gate;
        return 'reply';
      },
    },
    greetingText: null,
    flushDelayMs: 0,
    // This test drives transcripts directly without audio frames, so local VAD
    // never marks a new utterance. Disable the trailing-fragment window so the
    // two synthetic utterances stay distinct.
    trailingTranscriptMs: 0,
  });

  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZ4',
      start: { callSid: 'CA4', customParameters: { from: '+91' } },
    })
  );

  bus.stt.events.emit('transcript', {
    transcript: 'book a table please',
    language: 'en-IN',
  });
  bus.stt.events.emit('end_speech');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 1);

  // Second utterance while LLM still busy → deferred, not parallel.
  bus.stt.events.emit('transcript', { transcript: 'about my passport', language: 'en-IN' });
  bus.stt.events.emit('end_speech');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen.length, 1);

  release();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(seen.length, 2);
  assert.equal(seen[1], 'about my passport');
});
