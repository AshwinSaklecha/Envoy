import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isUsableTranscript,
  resolvePinnedLanguage,
  PINNABLE_LANGUAGES,
} from '../src/voice/transcript.js';

test('transcript: usable Hindi/English short phrases pass', () => {
  assert.equal(isUsableTranscript('I want to book a table'), true);
  assert.equal(isUsableTranscript('Yes please'), true);
  assert.equal(isUsableTranscript('I want to book a table'), true);
  assert.equal(isUsableTranscript('Order a pizza'), true);
});

test('transcript: garbage and empty fail', () => {
  assert.equal(isUsableTranscript(''), false);
  assert.equal(isUsableTranscript('   '), false);
  assert.equal(isUsableTranscript('\uFFFD\uFFFD'), false);
  assert.equal(isUsableTranscript('...'), false);
  assert.equal(isUsableTranscript('a'), false);
});

test('transcript: PINNABLE_LANGUAGES includes major Indian languages', () => {
  // Primary languages
  assert.ok(PINNABLE_LANGUAGES.has('hi-IN'));
  assert.ok(PINNABLE_LANGUAGES.has('en-IN'));
  // All major Indian languages should be pinnable (not discarded)
  assert.ok(PINNABLE_LANGUAGES.has('kn-IN'));
  assert.ok(PINNABLE_LANGUAGES.has('ta-IN'));
  assert.ok(PINNABLE_LANGUAGES.has('te-IN'));
  assert.ok(PINNABLE_LANGUAGES.has('bn-IN'));
  assert.ok(PINNABLE_LANGUAGES.has('mr-IN'));
  // resolvePinnedLanguage: pinnable lang is kept; null falls back to current
  assert.equal(resolvePinnedLanguage('en-IN', 'hi-IN'), 'en-IN');
  assert.equal(resolvePinnedLanguage('kn-IN', 'hi-IN'), 'kn-IN'); // kn-IN now pinnable
  assert.equal(resolvePinnedLanguage(null, 'en-IN'), 'en-IN');
  // Unknown/unsupported lang code falls back to current
  assert.equal(resolvePinnedLanguage('zh-CN', 'hi-IN'), 'hi-IN');
});
