#!/usr/bin/env node
/**
 * List the most recent WhatsApp messages for this account (both directions)
 * so we can see whether the user's inbound message to the sandbox actually
 * reached Twilio, and confirm the 63016 pattern.
 *
 * Usage: node scripts/whatsapp-recent.mjs [limit]
 */
import 'dotenv/config';
import Twilio from 'twilio';

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const me = process.env.DEMO_CALLER_PHONE || '+917014472677';

if (!accountSid || !authToken) {
  console.error('Missing TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN in .env');
  process.exit(1);
}

const client = Twilio(accountSid, authToken);
const limit = Number(process.argv[2] || 12);

const list = await client.messages.list({ limit });
console.log(`Latest ${list.length} messages on the account:\n`);
for (const m of list) {
  const when = m.dateCreated ? (m.dateCreated.toISOString?.() ?? String(m.dateCreated)) : '?';
  const status = m.status ?? '?';
  const errCode = m.errorCode ?? m.error_code ?? 'null';
  const body = (m.body ?? '').slice(0, 60).replace(/\n/g, ' ');
  const dir = m.direction === 'inbound' ? '← IN ' : '→ OUT';
  console.log(
    `${dir} ${when}  ${m.from} -> ${m.to}  [${status} err=${errCode}]  "${body}"`
  );
}

console.log('\n---');
const myDigits = me.replace(/\D/g, '').slice(-10);
const recentIn = list.filter(
  (m) => m.direction === 'inbound' && String(m.from).replace(/\D/g, '').endsWith(myDigits)
);
console.log(`Inbound messages from your number in this batch: ${recentIn.length}`);
if (recentIn.length === 0) {
  console.log('⚠ Twilio has NOT received any inbound message from your number recently.');
  console.log('  That means the sandbox did not see your message — the membership may have');
  console.log('  expired, so a plain "hi" does not open the window. Use "join <code>" instead.');
}
