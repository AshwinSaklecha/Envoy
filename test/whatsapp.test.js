import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getExpectedTwilioSignature } from 'twilio/lib/webhooks/webhooks.js';
import { createMediaStore } from '../src/whatsapp/media-store.js';
import {
  downloadTwilioMedia,
  normalizeWhatsAppPhone,
} from '../src/whatsapp/twilio-media.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('whatsapp: normalize phone strips whatsapp: prefix', () => {
  assert.equal(normalizeWhatsAppPhone('whatsapp:+919876543210'), '+919876543210');
  assert.equal(normalizeWhatsAppPhone('+919876543210'), '+919876543210');
});

test('whatsapp: media store save / read / delete', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envoy-media-'));
  const store = createMediaStore({ dir });
  const phone = '+919811122233';
  const buf = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  store.save(phone, buf, 'image/jpeg');
  const latest = store.readLatest(phone);
  assert.ok(latest);
  assert.equal(latest.contentType, 'image/jpeg');
  assert.deepEqual(latest.buffer, buf);
  assert.equal(store.deleteLatest(phone), true);
  assert.equal(store.getLatest(phone), null);
  assert.equal(fs.existsSync(latest.path), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('whatsapp: downloadTwilioMedia sends Basic auth', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (h) => (h === 'content-type' ? 'image/jpeg' : null) },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    };
  };
  const result = await downloadTwilioMedia({
    mediaUrl: 'https://api.twilio.com/media/ME123',
    accountSid: 'ACxxx',
    authToken: 'secret',
    fetchImpl: fakeFetch,
  });
  assert.equal(result.contentType, 'image/jpeg');
  assert.deepEqual(result.buffer, Buffer.from([1, 2, 3]));
  const auth = calls[0].opts.headers.Authorization;
  assert.ok(auth.startsWith('Basic '));
  const decoded = Buffer.from(auth.slice(6), 'base64').toString();
  assert.equal(decoded, 'ACxxx:secret');
});

test('whatsapp: inbound webhook stores media via stubbed fetch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envoy-wa-'));
  const store = createMediaStore({ dir });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.twilio.com')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => Buffer.from('PNGDATA').buffer,
      };
    }
    return prevFetch(url, opts);
  };

  // Temporarily clear publicWebhookUrl so the signature validator falls back
  // to req.protocol://req.host (the local test URL) instead of the ngrok URL
  // from .env — otherwise the signed URL won't match.
  const savedWebhookUrl = config.publicWebhookUrl;
  config.publicWebhookUrl = undefined;

  const authToken = 'tok';
  const app = createApp({
    mediaStore: store,
    twilioCredentials: { accountSid: 'AC1', authToken },
  });
  const { server, port } = await listen(app);
  try {
    const params = {
      From: 'whatsapp:+919900011122',
      NumMedia: '1',
      MediaUrl0: 'https://api.twilio.com/media/ME1',
      MediaContentType0: 'image/png',
    };
    // Twilio signs the full URL including the path. When no PUBLIC_WEBHOOK_URL
    // is configured the app falls back to req.protocol://req.host, so we sign
    // against the local URL the test actually posts to.
    const url = `http://127.0.0.1:${port}/whatsapp/inbound`;
    const signature = getExpectedTwilioSignature(authToken, url, params);
    const body = new URLSearchParams(params);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': signature,
      },
      body,
    });
    assert.equal(res.status, 200);
    const latest = store.getLatest('+919900011122');
    assert.ok(latest);
    assert.equal(latest.contentType, 'image/png');
  } finally {
    config.publicWebhookUrl = savedWebhookUrl;
    globalThis.fetch = prevFetch;
    await closeServer(server);
    store.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

