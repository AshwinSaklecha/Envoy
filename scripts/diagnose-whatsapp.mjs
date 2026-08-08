#!/usr/bin/env node
/**
 * Empirical WhatsApp delivery diagnosis.
 *
 * Sends ONE real test message via the Twilio API to DEMO_CALLER_PHONE, prints
 * the FULL create response (sid + status + any errorCode/errorMessage), then
 * polls that message's status until it settles and reports
 * status / errorCode / errorMessage. Nothing is swallowed.
 *
 * A create that returns ok:true can still silently fail afterwards — a message
 * shows "queued"/"sending" first, then lands on delivered / undelivered /
 * failed. That settled state is where the real error lives.
 *
 * Usage: node scripts/diagnose-whatsapp.mjs
 */
import 'dotenv/config';
import Twilio from 'twilio';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const fromWhatsApp = process.env.TWILIO_WHATSAPP_NUMBER; // e.g. whatsapp:+14155238886
const to = process.env.DEMO_CALLER_PHONE || '+917014472677';

if (!accountSid || !authToken || !fromWhatsApp) {
  console.error('Missing TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_WHATSAPP_NUMBER in .env');
  process.exit(1);
}

const client = Twilio(accountSid, authToken);
const body = `Envoy diagnostic ${Date.now()} — if you can read this, WhatsApp delivery works.`;

try {
  console.log('→ sending…');
  console.log(`  from: ${fromWhatsApp}`);
  console.log(`  to:   ${to}`);
  console.log(`  body: ${body}`);
  const msg = await client.messages.create({
    from: fromWhatsApp.startsWith('whatsapp:') ? fromWhatsApp : `whatsapp:${fromWhatsApp}`,
    to: to.startsWith('whatsapp:') ? to : `whatsapp:${to}`,
    body,
  });

  console.log('\n← FULL create response:');
  console.log(JSON.stringify(
    {
      sid: msg.sid,
      status: msg.status,
      errorCode: msg.errorCode ?? null,
      errorMessage: msg.errorMessage ?? null,
      to: msg.to,
      from: msg.from,
      direction: msg.direction,
      accountSid: msg.accountSid,
      dateCreated: msg.dateCreated,
      numSegments: msg.numSegments,
      price: msg.price ?? null,
    },
    null,
    2
  ));

  const sid = msg.sid;

  // Fetch once immediately (create may already carry a terminal status), then
  // poll until the message settles or we give up (~85s max).
  let last = await client.messages(sid).fetch();
  console.log('\n← IMMEDIATE fetch:');
  console.log(JSON.stringify(
    {
      sid: last.sid,
      status: last.status,
      errorCode: last.errorCode ?? null,
      errorMessage: last.errorMessage ?? null,
      price: last.price ?? null,
    },
    null,
    2
  ));

  const TERMINAL = new Set(['delivered', 'undelivered', 'failed', 'sent']);
  let attempt = 0;
  while (!TERMINAL.has(last.status) && attempt < 20) {
    attempt += 1;
    const waitMs = attempt <= 5 ? 3000 : 5000;
    console.log(`\n→ waiting ${waitMs / 1000}s before re-check (attempt ${attempt})…`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    last = await client.messages(sid).fetch();
    console.log(
      `  status=${last.status} errorCode=${last.errorCode ?? 'null'} errorMessage=${last.errorMessage ?? 'null'}`
    );
  }

  console.log('\n══════════ FINAL DIAGNOSIS ══════════');
  console.log(JSON.stringify(
    {
      sid: last.sid,
      status: last.status,
      errorCode: last.errorCode ?? null,
      errorMessage: last.errorMessage ?? null,
      errorCodes: last.errorCodes ?? null,
      to: last.to,
      from: last.from,
      price: last.price ?? null,
    },
    null,
    2
  ));

  if (last.errorCode) {
    console.log(`\n!!! Twilio errorCode=${last.errorCode}: ${last.errorMessage}`);
    console.log('→ Look up https://www.twilio.com/docs/api/errors/' + last.errorCode);
    console.log('  Common WhatsApp failures:');
    console.log('    63016  — message outside the 24h customer-service window (needs a pre-approved template)');
    console.log('    63010 / 63017  — recipient has not joined the WhatsApp Sandbox (join code expires after 72h)');
    process.exitCode = 1;
  } else if (last.status === 'delivered' || last.status === 'sent') {
    console.log('\n✓ Message was accepted and delivered by WhatsApp — the sending path works.');
    console.log('  If you still did not receive it, check that the sandbox chat is open on your phone');
    console.log('  (the sender is a business account; the first message can take a moment).');
  } else if (last.status === 'undelivered') {
    console.log('\n⚠ Twilio reports "undelivered" with no errorCode — the recipient did not get it.');
    console.log('  Top cause on the sandbox: the 72h join expired. Re-join by messaging the join code.');
    process.exitCode = 1;
  } else {
    console.log(`\n⚠ Final status "${last.status}" after polling — re-run to confirm.`);
  }
} catch (err) {
  console.error('\n✗ Twilio create threw (message NOT accepted):');
  console.error(`  code: ${err.code ?? 'n/a'}`);
  console.error(`  status: ${err.status ?? 'n/a'}`);
  console.error(`  moreInfo: ${err.moreInfo ?? 'n/a'}`);
  console.error(`  message: ${err.message}`);
  if (err.details) console.error(`  details: ${JSON.stringify(err.details)}`);
  process.exitCode = 1;
}
