import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmailSender,
  formatFilingReceipt,
} from '../src/receipt/email.js';
import { createWhatsAppSender } from '../src/receipt/whatsapp.js';
import { createOutboundCaller } from '../src/notify/outbound.js';

test('receipt: formatFilingReceipt includes reference', () => {
  const text = formatFilingReceipt({
    name: 'Asha',
    kind: 'booking',
    reference_no: 'ORDER-ABC123',
    summary: 'Table for 2',
  });
  assert.ok(text.includes('ORDER-ABC123'));
  assert.ok(text.includes('Asha'));
  assert.ok(text.includes('booking'));
});

test('receipt: email sender refuses without API key (honest)', async () => {
  const email = createEmailSender({ apiKey: null, from: 'Envoy <x@y.z>' });
  const res = await email.send({
    to: 'a@b.c',
    subject: 'hi',
    text: 'body',
  });
  assert.equal(res.ok, false);
  assert.ok(res.error.includes('RESEND_API_KEY'));
});

test('receipt: email sender posts to Resend when configured', async () => {
  const calls = [];
  const email = createEmailSender({
    apiKey: 're_test',
    from: 'Envoy <onboarding@resend.dev>',
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'email_123' }),
      };
    },
  });
  const res = await email.send({
    to: 'user@example.com',
    subject: 'Envoy receipt',
    text: 'ref 1',
  });
  assert.equal(res.ok, true);
  assert.equal(res.id, 'email_123');
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.ok(calls[0].opts.headers.Authorization.includes('re_test'));
});

test('whatsapp sender: refuses when not configured', async () => {
  const wa = createWhatsAppSender({});
  const res = await wa.sendMessage('+9198', 'hello');
  assert.equal(res.ok, false);
});

test('whatsapp sender: uses injected twilio client', async () => {
  const wa = createWhatsAppSender({
    accountSid: 'AC',
    authToken: 'tok',
    fromWhatsApp: 'whatsapp:+14155238886',
    client: {
      messages: {
        create: async (args) => {
          assert.equal(args.to, 'whatsapp:+919876543210');
          assert.equal(args.from, 'whatsapp:+14155238886');
          return { sid: 'SM1', status: 'queued' };
        },
      },
    },
  });
  const res = await wa.sendMessage('+919876543210', 'receipt');
  assert.equal(res.ok, true);
  assert.equal(res.sid, 'SM1');
});

test('outbound: refuses without config', async () => {
  const caller = createOutboundCaller({});
  const res = await caller.callUser({ phone: '+9198' });
  assert.equal(res.ok, false);
});

test('outbound: places call via injected client', async () => {
  const caller = createOutboundCaller({
    accountSid: 'AC',
    authToken: 'tok',
    fromNumber: '+18005550100',
    publicWebhookUrl: 'https://abc.ngrok-free.app',
    client: {
      calls: {
        create: async (args) => {
          assert.equal(args.to, '+919876543210');
          assert.equal(args.from, '+18005550100');
          assert.ok(args.url.includes('/voice/outbound'));
          assert.ok(args.url.includes('caseId=42'));
          return { sid: 'CA1', status: 'queued' };
        },
      },
    },
  });
  const res = await caller.callUser({
    phone: '+919876543210',
    caseId: 42,
    reason: 'overdue',
  });
  assert.equal(res.ok, true);
  assert.equal(res.sid, 'CA1');
});
