#!/usr/bin/env node
/**
 * Fetch the Twilio WhatsApp Sandbox join details (join code + sandbox number)
 * from the Content API. The sandbox join code expires 72h after the channel is
 * created; texting "join <code>" to the sandbox number joins AND re-opens the
 * 24h customer-service window for free-form outbound messages.
 *
 * Usage: node scripts/whatsapp-sandbox-info.mjs
 */
import 'dotenv/config';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;

if (!accountSid || !authToken) {
  console.error('Missing TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN in .env');
  process.exit(1);
}

const basic = Buffer.from(`${accountSid}:${authToken}`).toString('base64');

const tryFetch = async (url) => {
  const res = await fetch(url, { headers: { Authorization: `Basic ${basic}` } });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { res, json, text };
};

try {
  // Primary: Content API sandbox endpoint (v1).
  const { res, json } = await tryFetch('https://content.twilio.com/v1/Sandbox');
  if (res.ok && json) {
    console.log('Sandbox (content.twilio.com/v1/Sandbox):');
    console.log(JSON.stringify(json, null, 2));
    const code = json.sandboxUsername ?? json.usernames?.[0] ?? json.username ?? json.sandboxUser;
    const number = json.phoneNumber ?? json.sandboxNumber ?? process.env.TWILIO_WHATSAPP_NUMBER;
    if (code) {
      console.log('\n══════════ JOIN INSTRUCTIONS ══════════');
      console.log(`  1. Open WhatsApp on ${process.env.DEMO_CALLER_PHONE || 'your phone'}`);
      console.log(`  2. Message the sandbox number:  ${number}`);
      console.log(`     with EXACTLY:                join ${code}`);
      console.log('\n  That joins you (or re-joins after the 72h expiry) AND opens');
      console.log('  a fresh 24h window where free-form outbound messages are allowed.');
    }
    process.exit(0);
  }
  console.log(`Content API v1 failed (${res.status}): ${res.statusText}`);
  console.log(`  body: ${json ? JSON.stringify(json) : text}`);

  // Fallback: the old messenger/v1 sandbox endpoint.
  const fb = await tryFetch(
    `https://messaging.twilio.com/v1/Sandbox`
  );
  console.log(`\nMessaging API fallback (${fb.res.status}):`);
  console.log(fb.json ? JSON.stringify(fb.json, null, 2) : fb.text);
  if (fb.res.ok && fb.json?.username) {
    console.log(`\nJoin code: ${fb.json.username}`);
    console.log(`Sandbox number: ${fb.json.phoneNumber}`);
  }
} catch (err) {
  console.error('Fetch failed:', err.message);
  process.exit(1);
}
