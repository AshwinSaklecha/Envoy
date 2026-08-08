import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import { logger, redactPII } from '../logger.js';
import {
  SYSTEM_PROMPT,
  findSafeHistoryCut,
  isTimeoutError,
  phoneHint,
  recoveryText,
  safeJson,
  withTimeout,
} from './prompt.js';


/**
 * Claude orchestrator — PRIMARY path for hackathon day.
 * Bound to Envoy MCP tools.
 */
export async function createClaudeOrchestrator({
  apiKey,
  model,
  db,
  consent,
  mediaStore = null,
  whatsapp = null,
  receipt = null,
  notify = null,
  webcmd = null,
}) {
  /**
   * Optional callback fired after every MCP tool call with
   * { tool, args, result, ok }. Used by the text harness (/agent/turn,
   * scripts/chat.mjs) to show what the agent decided to do. The voice path
   * does not pass it, so live calls are unaffected.
   * Overridable per-turn via handleTurn({ ..., onToolEvent }).
   */
  let toolEventSink = null;

  function emitToolEvent(evt) {
    try {
      toolEventSink?.(evt);
    } catch (err) {
      logger.warn({ err: err.message, tool: evt.tool }, 'tool event sink failed');
    }
  }
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY required');

  const anthropic = new Anthropic({ apiKey });
  const mcpServer = createMcpServer({
    db,
    consent,
    mediaStore,
    whatsapp,
    receipt,
    notify,
    webcmd,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'envoy-orchestrator', version: '0.1.0' });

  await mcpServer.connect(serverTransport);
  await mcpClient.connect(clientTransport);

  const listed = await mcpClient.listTools();
  const tools = listed.tools.map((t) => {
    const schema = { ...(t.inputSchema || { type: 'object', properties: {} }) };
    delete schema.$schema;
    return {
      name: t.name,
      description: t.description || t.name,
      input_schema: schema,
    };
  });

  async function handleTurn({ text, session, history, onToolEvent }) {
    if (onToolEvent) toolEventSink = typeof onToolEvent === 'function' ? onToolEvent : null;
    history.push({ role: 'user', content: redactPII(text) });

    const system = SYSTEM_PROMPT + phoneHint(session);

    // claude-sonnet-5 has Adaptive Thinking ON by default (released 2026-06-30).
    // For voice we disable it — thinking adds latency + eats the token budget.
    // max_tokens must be large enough even without thinking; 8000 is safe.
    // temperature/top_p/top_k must NOT be set on claude-sonnet-5 (returns 400).
    // A live voice agent must never hang in silence: every LLM call and every
    // MCP tool call is wrapped in a timeout. On timeout we apologise to the
    // caller and end the turn cleanly instead of letting the call go dead.
    const llmTimeoutMs = 30_000;
    const toolTimeoutMs = 45_000;

    let response;
    try {
      response = await withTimeout(
        anthropic.messages.create({
          model,
          max_tokens: 8000,
          thinking: { type: 'disabled' },
          system,
          tools,
          messages: truncateHistory(history),
        }),
        llmTimeoutMs,
        'claude initial'
      );
    } catch (err) {
      history.pop(); // drop the user turn we pushed — caller gets an apology
      return recoveryText('apology');
    }

    while (response.stop_reason === 'tool_use') {
      const assistantContent = response.content;
      history.push({ role: 'assistant', content: assistantContent });

      const toolResults = [];
      for (const block of assistantContent) {
        if (block.type !== 'tool_use') continue;
        logger.info({ tool: block.name, callSid: session?.callSid }, 'claude tool_use');
        try {
          const result = await withTimeout(
            mcpClient.callTool({ name: block.name, arguments: block.input ?? {} }),
            toolTimeoutMs,
            `claude tool:${block.name}`
          );
          const payload =
            result.structuredContent ??
            (result.content?.[0]?.text
              ? safeJson(result.content[0].text)
              : result.content);
          const ok = !result.isError;
          emitToolEvent({
            tool: block.name,
            args: block.input ?? {},
            result: payload,
            ok,
          });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: JSON.stringify(payload),
            is_error: !ok,
          });
        } catch (err) {
          emitToolEvent({
            tool: block.name,
            args: block.input ?? {},
            result: { error: err.message },
            ok: false,
          });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: JSON.stringify({ error: err.message }),
            is_error: true,
          });
        }
      }

      history.push({ role: 'user', content: toolResults });
      try {
        response = await withTimeout(
          anthropic.messages.create({
            model,
            max_tokens: 8000,
            thinking: { type: 'disabled' },
            system,
            tools,
            messages: truncateHistory(history),
          }),
          llmTimeoutMs,
          'claude tool-loop followup'
        );
      } catch (err) {
        // The tool calls already ran — keep the conversation history intact
        // and tell the caller we could not finish summarising.
        logger.error(
          { err: err.message, callSid: session?.callSid, timeout: isTimeoutError(err) },
          'claude followup failed after tool calls'
        );
        history.pop(); // remove the pending user tool_result block
        return recoveryText('apology');
      }
    }

    history.push({ role: 'assistant', content: response.content });
    const spoken = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(' ')
      .trim();
    return spoken || 'Maaf kijiye, main samajh nahi paayi. Phir se boliye?';
  }

  async function close() {
    await mcpClient.close();
    await mcpServer.close();
  }

  return { provider: 'anthropic', handleTurn, close, tools };
}

/**
 * Trim history to the most recent N turns to prevent context window overflow
 * on long calls. A "turn" is 2..3 entries (user, assistant, optional
 * user[tool_result]). The raw cut is adjusted backwards via
 * findSafeHistoryCut so we never orphan an assistant tool_use without its
 * tool_result (or vice versa) — Anthropic rejects such sequences with a 400.
 *
 * @param {Array} history
 * @param {number} maxEntries  max raw entries to keep (default: 12 turns * 3)
 * @returns {Array}
 */
function truncateHistory(history, maxEntries = 36) {
  if (history.length <= maxEntries) return history;
  const cut = findSafeHistoryCut(history, history.length - maxEntries);
  // Always drop from the start (oldest), never the end.
  return history.slice(cut);
}


/** @deprecated use createClaudeOrchestrator — kept as alias for older imports */
export const createOrchestrator = createClaudeOrchestrator;
