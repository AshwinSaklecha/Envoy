#!/usr/bin/env node
/**
 * One text turn against the live Envoy server (/agent/turn).
 * Shares WhatsApp mediaStore with voice — send docs to the Twilio sandbox.
 *
 * Usage:
 *   node scripts/agent-turn.js "Namaste, I want to file a grievance"
 *   node scripts/agent-turn.js --session demo1 "here are my details..."
 */
import 'dotenv/config';

const phone = process.env.DEMO_CALLER_PHONE || '+917014472677';
const base = process.env.AGENT_BASE_URL || 'http://127.0.0.1:3000';

const args = process.argv.slice(2);
let sessionId = `text_${phone.replace(/\W/g, '')}`;
const textParts = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--session' && args[i + 1]) {
    sessionId = args[++i];
    continue;
  }
  textParts.push(args[i]);
}
const text = textParts.join(' ').trim();
if (!text) {
  console.error('Usage: node scripts/agent-turn.js [--session id] "message"');
  process.exit(1);
}

const res = await fetch(`${base}/agent/turn`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone, text, sessionId }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok || !data.ok) {
  console.error('FAIL', res.status, data);
  process.exit(1);
}
console.log('session:', data.sessionId);
console.log('envoy:', data.reply);
