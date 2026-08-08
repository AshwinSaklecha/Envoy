/**
 * Live-call regressions from 2026-08-08: Sarvam's VAD signals never arrived, so
 * the loop chopped one sentence into several turns and could not detect
 * barge-in. These cover the local-VAD replacement end to end, by feeding real
 * audio frames through the Twilio media handler.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { pcm16ToMuLaw } from '../src/audio/mulaw.js';
import { attachMediaStream } from '../src/voice/media-stream.js';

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
    bus.stt = {
      events,
      connect() {
        events.emit('open');
      },
      sendAudio() {},
      close() {},
    };
    return bus.stt;
  };
}

/**
 * TTS that streams audio over time, so barge-in has something to cut off.
 * Frames are bounded and the timer is unref'd so a test can never hang the
 * runner if the stream is left open.
 */
function mockTtsFactory(bus) {
  return () => {
    const events = new EventEmitter();
    let timer = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const inst = {
      events,
      connect() {
        queueMicrotask(() => events.emit('open'));
      },
      speak(text) {
        bus.spoken.push(text);
        let frames = 0;
        timer = setInterval(() => {
          events.emit('audio', Buffer.alloc(80, 0xff));
          if (++frames >= 60) {
            stop();
            events.emit('final');
          }
        }, 5);
        timer.unref?.();
      },
      close: stop,
    };
    bus.tts = inst;
    return inst;
  };
}

/** 20ms Twilio media frame at the given PCM amplitude. */
function mediaFrame(streamSid, amplitude) {
  const pcm = Buffer.alloc(160 * 2);
  for (let i = 0; i < 160; i++) {
    pcm.writeInt16LE(i % 2 === 0 ? amplitude : -amplitude, i * 2);
  }
  return JSON.stringify({
    event: 'media',
    streamSid,
    media: { payload: pcm16ToMuLaw(pcm).toString('base64') },
  });
}

function sendFrames(ws, streamSid, amplitude, count) {
  for (let i = 0; i < count; i++) ws.emit('message', mediaFrame(streamSid, amplitude));
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function startCall(overrides = {}) {
  const ws = mockTwilioWs();
  const bus = { spoken: [], turns: [] };
  attachMediaStream({
    twilioWs: ws,
    deps: {
      createStt: mockSttFactory(bus),
      createTts: mockTtsFactory(bus),
      handleTurn: async ({ text }) => {
        bus.turns.push(text);
        return overrides.reply ?? 'agent reply';
      },
    },
    greetingText: null,
    flushDelayMs: 10,
    ...overrides.media,
  });
  ws.emit(
    'message',
    JSON.stringify({
      event: 'start',
      streamSid: 'MZV',
      start: { callSid: 'CAV', customParameters: { from: '+91' } },
    })
  );
  return { ws, bus };
}

test('one sentence with a mid-speech pause produces exactly one turn', async () => {
  const { ws, bus } = startCall();

  // Caller speaks, transcripts stream in while audio is still loud.
  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'I want to', language: 'en-IN' });
  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'order some', language: 'en-IN' });
  // Brief pause (200ms) — must NOT end the utterance.
  sendFrames(ws, 'MZV', 20, 10);
  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'lays chips', language: 'en-IN' });
  await tick(30);
  assert.deepEqual(bus.turns, [], 'no turn should fire while the caller is talking');

  // Caller stops: 800ms of silence ends the utterance.
  sendFrames(ws, 'MZV', 20, 70);
  await tick(60);

  assert.equal(bus.turns.length, 1, 'the whole sentence must be a single turn');
  assert.equal(bus.turns[0], 'I want to order some lays chips');
});

test('a transcript arriving after the flush does not spawn a second turn', async () => {
  const { ws, bus } = startCall();

  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'search for lays', language: 'en-IN' });
  sendFrames(ws, 'MZV', 20, 70); // silence ends utterance
  await tick(60);
  assert.equal(bus.turns.length, 1);

  // Sarvam delivers the tail of the same sentence late.
  bus.stt.events.emit('transcript', { transcript: 'please', language: 'en-IN' });
  await tick(60);
  assert.equal(bus.turns.length, 1, 'trailing fragment must not become its own turn');
});

test('speaking while the agent replies barges in and stops the audio', async () => {
  const { ws, bus } = startCall();

  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'open zepto', language: 'en-IN' });
  sendFrames(ws, 'MZV', 20, 70);
  await tick(60);
  assert.equal(bus.spoken.length, 1, 'agent should be replying');

  const framesBefore = ws.sent.filter((m) => m.event === 'media').length;
  assert.ok(framesBefore > 0, 'agent audio should be streaming');

  // Caller interrupts.
  sendFrames(ws, 'MZV', 6000, 5);
  await tick(30);

  assert.ok(
    ws.sent.some((m) => m.event === 'clear'),
    'barge-in must clear the Twilio audio buffer'
  );
  const framesAfter = ws.sent.filter((m) => m.event === 'media').length;
  await tick(30);
  const framesLater = ws.sent.filter((m) => m.event === 'media').length;
  assert.equal(framesLater, framesAfter, 'agent audio must stop after barge-in');
});

test('the interrupting utterance becomes the next turn', async () => {
  const { ws, bus } = startCall();

  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'open zepto', language: 'en-IN' });
  sendFrames(ws, 'MZV', 20, 70);
  await tick(60);
  assert.deepEqual(bus.turns, ['open Zepto']);

  // Interrupt mid-reply with a correction.
  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'no wait, blinkit', language: 'en-IN' });
  sendFrames(ws, 'MZV', 20, 70);
  await tick(60);

  // The brand corrector normalises brand names to their canonical casing.
  assert.deepEqual(bus.turns, ['open Zepto', 'no wait, Blinkit']);
});

test('a short interruption is enough to cut the agent off', async () => {
  const { ws, bus } = startCall();

  sendFrames(ws, 'MZV', 6000, 5);
  bus.stt.events.emit('transcript', { transcript: 'open zepto', language: 'en-IN' });
  sendFrames(ws, 'MZV', 20, 70);
  await tick(60);
  assert.equal(bus.spoken.length, 1, 'agent should be replying');
  assert.ok(
    ws.sent.filter((m) => m.event === 'media').length > 0,
    'agent audio should be streaming'
  );

  // A 40ms burst — the caller getting "stop!" out over the reply. This is
  // below the 3-frame debounce a normal turn start requires, so it only cuts
  // through because barge-in detection is deliberately more sensitive.
  sendFrames(ws, 'MZV', 6000, 2);
  await tick(30);

  assert.ok(
    ws.sent.some((m) => m.event === 'clear'),
    'a short interruption must still clear the Twilio audio buffer'
  );
  const framesAfter = ws.sent.filter((m) => m.event === 'media').length;
  await tick(30);
  assert.equal(
    ws.sent.filter((m) => m.event === 'media').length,
    framesAfter,
    'agent audio must stop after a short barge-in'
  );
});

test('a burst too short for a turn start does not fire while the agent is quiet', async () => {
  const { ws, bus } = startCall();

  // Same 40ms burst, but with nothing playing: the normal debounce applies, so
  // this must not open an utterance and swallow the transcript that follows.
  sendFrames(ws, 'MZV', 6000, 2);
  sendFrames(ws, 'MZV', 20, 5);
  bus.stt.events.emit('transcript', { transcript: 'open zepto', language: 'en-IN' });
  await tick(60);

  assert.deepEqual(bus.turns, ['open Zepto'], 'a blip must not gate the next turn');
});

test('background line noise alone never triggers a turn', async () => {
  const { ws, bus } = startCall();
  sendFrames(ws, 'MZV', 150, 200); // steady low-level hiss
  await tick(40);
  assert.deepEqual(bus.turns, []);
  assert.deepEqual(bus.spoken, []);
});
