import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mediaStreamTwiml,
  streamUrlFromPublicBase,
} from '../src/voice/twiml.js';

test('twiml: builds bidirectional Connect/Stream', () => {
  const xml = mediaStreamTwiml({
    streamUrl: 'wss://abc.ngrok-free.app/media-stream',
    parameters: { from: '+9198', callSid: 'CA123' },
  });
  assert.ok(xml.includes('<Connect>'));
  assert.ok(xml.includes('<Stream url="wss://abc.ngrok-free.app/media-stream">'));
  assert.ok(xml.includes('name="from"'));
  assert.ok(xml.includes('value="+9198"'));
  assert.ok(!xml.includes('<Gather'));
});

test('twiml: rejects non-wss URLs', () => {
  assert.throws(() => mediaStreamTwiml({ streamUrl: 'https://example.com' }));
});

test('twiml: streamUrlFromPublicBase rewrites https→wss', () => {
  assert.equal(
    streamUrlFromPublicBase('https://abc.ngrok-free.app'),
    'wss://abc.ngrok-free.app/media-stream'
  );
});
