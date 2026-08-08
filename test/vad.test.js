import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVad, frameRms } from '../src/voice/vad.js';

/** One 20ms Twilio frame: 160 PCM16 samples at the given amplitude. */
function frame(amplitude) {
  const buf = Buffer.alloc(160 * 2);
  for (let i = 0; i < 160; i++) {
    // Alternate sign so RMS reflects amplitude rather than DC offset.
    buf.writeInt16LE(i % 2 === 0 ? amplitude : -amplitude, i * 2);
  }
  return buf;
}

const SILENT = frame(20);
const LOUD = frame(6000);

function pushMany(vad, buf, count) {
  const events = [];
  for (let i = 0; i < count; i++) {
    const { event } = vad.push(buf);
    if (event) events.push(event);
  }
  return events;
}

test('frameRms measures amplitude and treats empty buffers as silence', () => {
  assert.equal(frameRms(Buffer.alloc(0)), 0);
  assert.ok(Math.abs(frameRms(frame(6000)) - 6000) < 1);
});

test('speech starts only after several consecutive loud frames', () => {
  const vad = createVad({ startFrames: 3 });
  assert.equal(vad.push(LOUD).event, null);
  assert.equal(vad.push(LOUD).event, null);
  assert.equal(vad.push(LOUD).event, 'start');
  assert.equal(vad.speaking, true);
});

test('an isolated loud blip does not trigger speech', () => {
  const vad = createVad({ startFrames: 3 });
  vad.push(LOUD);
  vad.push(SILENT);
  const events = pushMany(vad, SILENT, 50);
  assert.deepEqual(events, []);
  assert.equal(vad.speaking, false);
});

test('a mid-sentence pause shorter than silenceMs does not end the utterance', () => {
  const vad = createVad({ silenceMs: 700, startFrames: 3 });
  pushMany(vad, LOUD, 3);
  // 400ms of quiet == 20 frames, below the 700ms threshold.
  assert.deepEqual(pushMany(vad, SILENT, 20), []);
  assert.equal(vad.speaking, true, 'should still be mid-utterance');
  assert.deepEqual(pushMany(vad, LOUD, 5), []);
  assert.equal(vad.speaking, true);
});

test('speech ends after a full silenceMs of quiet', () => {
  const vad = createVad({ silenceMs: 700, startFrames: 3 });
  pushMany(vad, LOUD, 5);
  const events = pushMany(vad, SILENT, 40); // 800ms
  assert.deepEqual(events, ['end']);
  assert.equal(vad.speaking, false);
});

test('start and end alternate across consecutive utterances', () => {
  const vad = createVad({ silenceMs: 700, startFrames: 3 });
  const events = [
    ...pushMany(vad, LOUD, 10),
    ...pushMany(vad, SILENT, 40),
    ...pushMany(vad, LOUD, 10),
    ...pushMany(vad, SILENT, 40),
  ];
  assert.deepEqual(events, ['start', 'end', 'start', 'end']);
});

test('noise floor adapts so a noisy line still detects speech', () => {
  const vad = createVad({ startFrames: 3, minRms: 300 });
  pushMany(vad, frame(400), 100); // steady background hiss
  assert.ok(vad.noiseFloor > 300, 'floor should rise toward the ambient level');
  assert.deepEqual(pushMany(vad, LOUD, 3), ['start']);
});

test('interrupting the agent needs fewer loud frames than a normal turn start', () => {
  const vad = createVad({ startFrames: 3, bargeInStartFrames: 2 });
  vad.setAgentSpeaking(true);
  assert.equal(vad.push(LOUD).event, null);
  assert.equal(vad.push(LOUD).event, 'start', '40ms of speech must be enough to interrupt');
});

test('the noise floor stops adapting while the agent is speaking', () => {
  const vad = createVad({ minRms: 300 });
  vad.setAgentSpeaking(true);
  // The agent's own TTS echoing back on the inbound line. If this raised the
  // floor, the threshold would climb exactly when barge-in matters most.
  pushMany(vad, frame(400), 100);
  assert.equal(vad.noiseFloor, 300, 'agent echo must not desensitise detection');
});

test('a caller is still heard over an echo level that would mask a normal turn', () => {
  const quiet = frame(600);
  const idle = createVad({ startFrames: 3, minRms: 300, marginRatio: 2.2 });
  assert.deepEqual(pushMany(idle, quiet, 5), [], 'too soft to open a normal turn');

  const interrupting = createVad({ startFrames: 3, bargeInStartFrames: 2, minRms: 300 });
  interrupting.setAgentSpeaking(true);
  assert.deepEqual(pushMany(interrupting, quiet, 2), ['start']);
});

test('barge-in sensitivity can be switched off after repeated echo trips', () => {
  const vad = createVad({ startFrames: 3, bargeInStartFrames: 2 });
  vad.setAgentSpeaking(true);
  vad.setBargeInSensitivity(false);
  assert.deepEqual(pushMany(vad, LOUD, 2), [], 'falls back to the normal debounce');
  assert.equal(vad.push(LOUD).event, 'start');
});

test('reset clears speaking state between calls', () => {
  const vad = createVad({ startFrames: 3 });
  pushMany(vad, LOUD, 5);
  assert.equal(vad.speaking, true);
  vad.reset();
  assert.equal(vad.speaking, false);
  assert.equal(vad.push(LOUD).event, null, 'start debounce restarts after reset');
});
