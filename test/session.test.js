import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCallSession } from '../src/voice/session.js';

test('session: idle → listening → thinking → speaking → idle', () => {
  const s = createCallSession({
    callSid: 'CA1',
    streamSid: 'MZ1',
    from: '+91',
    to: '+12',
  });
  assert.equal(s.state, 'idle');
  s.onStartSpeech();
  assert.equal(s.state, 'listening');
  s.pushTranscript('namaste');
  s.onEndSpeech();
  assert.equal(s.state, 'thinking');
  assert.equal(s.takeTranscript(), 'namaste');
  assert.equal(s.peekTranscript(), '');
  const gen = s.beginSpeaking();
  assert.equal(s.state, 'speaking');
  assert.equal(s.finishSpeaking(gen), true);
  assert.equal(s.state, 'idle');
});

test('session: barge-in bumps generation and returns to listening', () => {
  const s = createCallSession({
    callSid: 'CA2',
    streamSid: 'MZ2',
    from: '+91',
    to: '+12',
  });
  const gen1 = s.beginSpeaking();
  assert.equal(s.state, 'speaking');
  const { bargedIn } = s.onStartSpeech();
  assert.equal(bargedIn, true);
  assert.equal(s.state, 'listening');
  assert.notEqual(s.speakingGeneration, gen1);
  // Stale TTS completion must be ignored.
  assert.equal(s.finishSpeaking(gen1), false);
  assert.equal(s.state, 'listening');
});

test('session: close is terminal', () => {
  const s = createCallSession({
    callSid: 'CA3',
    streamSid: 'MZ3',
    from: '+91',
    to: '+12',
  });
  s.close();
  assert.equal(s.state, 'closed');
  s.onStartSpeech(); // no-op, must not leave closed
  assert.equal(s.state, 'closed');
  assert.throws(() => s.beginSpeaking()); // setState('speaking') from closed throws
});
