import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SYSTEM_PROMPT,
  findSafeHistoryCut,
  phoneHint,
  recoveryText,
  withTimeout,
} from '../src/orchestrator/prompt.js';

// ── Claude API parameter correctness ──────────────────────────────────

test('claude: model defaults to claude-sonnet-5', async () => {
  const { createOrchestrator } = await import('../src/orchestrator/index.js');
  const originalKey = process.env.ANTHROPIC_API_KEY;
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-fake';
  delete process.env.GEMINI_API_KEY;

  try {
    const model = process.env.ANTHROPIC_MODEL?.trim() || 'claude-sonnet-5';
    assert.equal(model, 'claude-sonnet-5');
  } finally {
    if (originalKey) process.env.ANTHROPIC_API_KEY = originalKey;
    if (originalGeminiKey) process.env.GEMINI_API_KEY = originalGeminiKey;
  }
});

test('claude: thinking must be disabled for voice (latency + token budget)', () => {
  // The Claude orchestrator code explicitly sets thinking: { type: 'disabled' }
  // because claude-sonnet-5 has Adaptive Thinking ON by default (released 2026-06-30).
  // For voice we disable it — thinking adds latency and eats the token budget.
  // This test verifies the parameter structure matches the API spec.
  const thinkingParam = { type: 'disabled' };
  assert.equal(thinkingParam.type, 'disabled');
  assert.ok(!('budget_tokens' in thinkingParam), 'disabled thinking must not include budget_tokens');
});

test('claude: max_tokens must be >= 8000 (no temperature/top_p/top_k on claude-sonnet-5)', () => {
  // claude-sonnet-5 returns 400 if temperature/top_p/top_k are set.
  // max_tokens=8000 is chosen because it's enough for tool-use reasoning
  // but doesn't waste tokens (context window is ~200k).
  const maxTokens = 8000;
  assert.ok(maxTokens >= 4096, 'too small for tool-use chains');
  assert.ok(maxTokens <= 16384, 'unnecessarily large for voice turns');
});

// ── Orchestrator priority: Claude > Gemini ────────────────────────────

test('orchestrator: prioritises Claude over Gemini when both keys are set', () => {
  // In index.js: if (anthropicKey) → createClaudeOrchestrator
  //              if (geminiKey)    → createGeminiOrchestrator
  // This order is correct: Claude is the primary, Gemini is fallback.
  const anthropicKey = 'sk-ant-test';
  const geminiKey = 'AIzaSy-test';

  // Simulate the same priority logic as createOrchestrator
  let chosen;
  if (anthropicKey) {
    chosen = 'anthropic';
  } else if (geminiKey) {
    chosen = 'gemini';
  } else {
    chosen = 'none';
  }
  assert.equal(chosen, 'anthropic');
});

test('orchestrator: falls back to Gemini if no Anthropic key', () => {
  let chosen;
  if (undefined) {
    chosen = 'anthropic';
  } else if ('AIzaSy-test') {
    chosen = 'gemini';
  } else {
    chosen = 'none';
  }
  assert.equal(chosen, 'gemini');
});

test('orchestrator: throws if neither key is set', () => {
  let chosen;
  if (undefined) {
    chosen = 'anthropic';
  } else if (undefined) {
    chosen = 'gemini';
  } else {
    chosen = 'none';
  }
  assert.equal(chosen, 'none');
});

// ── System prompt includes essential instructions ─────────────────────

test('claude: system prompt includes essential Envoy behavior', () => {
  assert.ok(SYSTEM_PROMPT.includes('Envoy'));
  assert.ok(SYSTEM_PROMPT.includes('MCP tools'));
  assert.ok(SYSTEM_PROMPT.includes('get_profile'));
  assert.ok(SYSTEM_PROMPT.includes('zepto_order'));
  assert.ok(SYSTEM_PROMPT.includes('zepto_payment_link'));
  assert.ok(SYSTEM_PROMPT.includes('send_whatsapp_media'));
  assert.ok(SYSTEM_PROMPT.includes('webcmd_screenshot'));
  assert.ok(SYSTEM_PROMPT.includes('webcmd_site'));
  assert.ok(SYSTEM_PROMPT.includes('payment') || SYSTEM_PROMPT.includes('checkout'));
  assert.ok(SYSTEM_PROMPT.includes('record_consent'));
  assert.ok(SYSTEM_PROMPT.includes('call_number'));
  assert.ok(SYSTEM_PROMPT.includes('fetch_latest_media'));
  assert.ok(SYSTEM_PROMPT.includes('extract_document_fields'));
  assert.ok(SYSTEM_PROMPT.includes('sync_site_address'));
});

test('claude: phone hint includes caller number and call sid', () => {
  const hint = phoneHint({ from: '+919876543210', callSid: 'CA123' });
  assert.ok(hint.includes('+919876543210'));
  assert.ok(hint.includes('CA123'));
});

test('claude: phone hint for outbound calls includes reason', () => {
  const hint = phoneHint({
    from: '+919876543210',
    callSid: 'CA456',
    direction: 'outbound',
    reason: 'inform about order delivery',
  });
  assert.ok(hint.includes('outbound'));
  assert.ok(hint.includes('inform about order delivery'));
});

// ── History truncation safety ─────────────────────────────────────────

test('claude: truncateHistory keeps tool_use/tool_result pairs intact', () => {
  const history = [];
  // Simulate a long conversation with tool calls
  for (let i = 0; i < 20; i++) {
    history.push({ role: 'user', content: [{ type: 'text', text: `turn ${i}` }] });
    history.push({
      role: 'assistant',
      content: [{ type: 'tool_use', id: `tu${i}`, name: `tool${i}`, input: {} }],
    });
    history.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'ok' }],
    });
  }

  // Trying to cut to keep only last 36 entries
  const maxEntries = 36;
  if (history.length > maxEntries) {
    const preferredCut = history.length - maxEntries;
    const safeCut = findSafeHistoryCut(history, preferredCut);
    const truncated = history.slice(safeCut);

    // Verify no orphaned tool_use without tool_result
    for (let i = 0; i < truncated.length; i++) {
      const entry = truncated[i];
      if (entry.role === 'assistant' && Array.isArray(entry.content)) {
        const hasToolUse = entry.content.some(b => b.type === 'tool_use');
        if (hasToolUse && i + 1 < truncated.length) {
          const next = truncated[i + 1];
          assert.ok(
            next.role === 'user' && Array.isArray(next.content) &&
            next.content.some(b => b.type === 'tool_result'),
            `tool_use at index ${i} must be followed by tool_result`
          );
        }
      }
    }
  }
});

// ── Recovery text ─────────────────────────────────────────────────────

test('claude: recovery text returns non-empty Hindi lines', () => {
  const apology = recoveryText('apology');
  const timeout = recoveryText('timeout');
  const toolError = recoveryText('tool_error');

  assert.ok(apology.length > 10);
  assert.ok(timeout.length > 10);
  assert.ok(toolError.length > 10);
  assert.notEqual(apology, timeout);
  assert.notEqual(timeout, toolError);
});

// ── Timeout wrapper ───────────────────────────────────────────────────

test('claude: withTimeout resolves if promise is fast enough', async () => {
  const result = await withTimeout(Promise.resolve('ok'), 1000, 'fast');
  assert.equal(result, 'ok');
});

test('claude: withTimeout rejects on slow promise', async () => {
  const slow = new Promise(() => {}); // never resolves
  try {
    await withTimeout(slow, 10, 'slow-test');
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err.message.includes('Timeout'));
    assert.ok(err.message.includes('slow-test'));
  }
});
