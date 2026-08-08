#!/usr/bin/env node
/**
 * Text REPL for Envoy — drive the exact same agent as a phone call, minus
 * STT/TTS. Every message goes through the live orchestrator (/agent/turn) with
 * the same MCP tools and the same system prompt. Tool calls and their results
 * are printed so you can watch what the agent decided to do and why.
 *
 * Requirements: the Envoy server must be running (`npm start`).
 *
 * Usage:
 *   node scripts/chat.mjs                 # REPL (phone from .env DEMO_CALLER_PHONE)
 *   node scripts/chat.mjs --phone +9198...   # different caller number
 *   node scripts/chat.mjs --session s1       # persistent session id per conversation
 *   node scripts/chat.mjs "book 2 tickets for Pushpa"   # single-shot, no REPL
 *
 * REPL commands:
 *   /quit  or  /exit        leave
 *   /session <id>           switch conversation session
 */
import 'dotenv/config';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

let phone = process.env.DEMO_CALLER_PHONE || '+917014472677';
const base = process.env.AGENT_BASE_URL || 'http://127.0.0.1:3000';

function parseArgs(argv) {
  const args = { phone, sessionId: null, messages: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--phone' && argv[i + 1]) args.phone = argv[++i];
    else if (a === '--session' && argv[i + 1]) args.sessionId = argv[++i];
    else args.messages.push(a);
  }
  return args;
}

function defaultSessionId() {
  return `chat_${phone.replace(/\W/g, '')}`;
}

/** Compact, readable rendering of a tool result (truncates long blobs). */
function prettyToolResult(result) {
  if (result == null) return String(result);
  if (typeof result === 'string') {
    return result.length > 800 ? `${result.slice(0, 800)}…[truncated]` : result;
  }
  const json = JSON.stringify(result, null, 2);
  return json.length > 2000 ? `${json.slice(0, 2000)}\n…[truncated]` : json;
}

function renderToolEvents(toolEvents) {
  if (!toolEvents?.length) return '';
  const lines = ['\n—— tool calls ——'];
  toolEvents.forEach((evt, i) => {
    const badge = evt.ok ? '✓' : '✗ FAILED';
    lines.push(`  ${i + 1}. [${badge}] ${evt.tool}(${JSON.stringify(evt.args ?? {})})`);
    const rendered = prettyToolResult(evt.result);
    // Indent multi-line output so it stays visually nested under the tool.
    const indented = String(rendered)
      .split('\n')
      .map((l) => `     ${l}`)
      .join('\n');
    lines.push(indented);
  });
  return lines.join('\n');
}

async function sendTurn({ sessionId, text }) {
  const res = await fetch(`${base}/agent/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, text, sessionId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(`server error (${res.status}): ${data.error || res.statusText}`);
  }
  return data;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let sessionId = args.sessionId || defaultSessionId();

  const showTurn = async (text) => {
    const started = Date.now();
    const data = await sendTurn({ sessionId, text });
    const elapsedMs = Date.now() - started;
    console.log(renderToolEvents(data.toolEvents));
    console.log(`\nEnvoy: ${data.reply}`);
    console.log(`(${elapsedMs}ms · session ${data.sessionId})`);
  };

  // Single-shot mode.
  if (args.messages.length) {
    const text = args.messages.join(' ').trim();
    await showTurn(text);
    return;
  }

  console.log(`Envoy text harness — phone ${phone} · session ${sessionId}`);
  console.log('Type a message and press Enter. "/quit" to exit.');

  const rl = readline.createInterface({ input, output });
  rl.on('SIGINT', () => {
    console.log('\nbye');
    process.exit(0);
  });

  for (;;) {
    const line = (await rl.question('you> ')).trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (lower === '/quit' || lower === '/exit') {
      console.log('bye');
      rl.close();
      process.exit(0);
    }
    if (lower.startsWith('/session ')) {
      sessionId = line.slice('/session '.length).trim() || sessionId;
      console.log(`session → ${sessionId}`);
      continue;
    }
    if (lower.startsWith('/phone ')) {
      const next = line.slice('/phone '.length).trim();
      if (next) {
        phone.replace(/./g, () => ''); // no-op to keep `phone` const semantics clear
      }
      console.log('use --phone flag at startup to change the caller number');
      continue;
    }
    try {
      await showTurn(line);
    } catch (err) {
      console.error(`error: ${err.message}`);
    }
  }
}

main().catch((err) => {
  console.error(`fatal: ${err.message}`);
  process.exit(1);
});
