#!/usr/bin/env node
/**
 * Gemini + MCP smoke test (no Sarvam, no Twilio call).
 * One short turn: load profile for DEMO_CALLER_PHONE.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { openDb } from '../src/db/index.js';
import { createConsentStore } from '../src/session/consent.js';
import { createOrchestrator } from '../src/orchestrator/index.js';

const phone = process.env.DEMO_CALLER_PHONE || '+917014472677';
const db = openDb({
  path: ':memory:',
  encryptionKey:
    process.env.ENVOY_ENCRYPTION_KEY ||
    crypto.randomBytes(32).toString('base64'),
});
db.upsertProfile(phone, { name: 'Demo Caller', language: 'hi-IN' });

const consent = createConsentStore();
const orch = await createOrchestrator({ db, consent, portalLive: false });
console.log('provider:', orch.provider);

const history = [];
const reply = await orch.handleTurn({
  text: `Namaste. Mera number ${phone} hai. Kya aap mujhe pehchante ho?`,
  session: { from: phone, callSid: 'TEST_CA', language: 'hi-IN' },
  history,
});

console.log('reply:', reply);
await orch.close();
db.close();
