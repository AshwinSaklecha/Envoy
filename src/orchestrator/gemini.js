import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import { logger, redactPII } from '../logger.js';
import {
  extractGeminiFunctionCalls,
  extractGeminiText,
  geminiGenerateContent,
  toGeminiFunctionDeclarations,
} from '../llm/gemini.js';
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
 * Gemini orchestrator — temporary stand-in until ANTHROPIC_API_KEY is set.
 * Same MCP tools / same product behaviour as the Claude path.
 */
export async function createGeminiOrchestrator({
  apiKey,
  model = 'gemini-2.5-flash',
  db,
  consent,
  mediaStore = null,
  whatsapp = null,
  receipt = null,
  notify = null,
  webcmd = null,
}) {
  if (!apiKey) throw new Error('GEMINI_API_KEY required');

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
  const mcpClient = new Client({ name: 'envoy-orchestrator-gemini', version: '0.1.0' });
  await mcpServer.connect(serverTransport);
  await mcpClient.connect(clientTransport);

  const listed = await mcpClient.listTools();
  const anthropicStyleTools = listed.tools.map((t) => {
    const schema = { ...(t.inputSchema || { type: 'object', properties: {} }) };
    delete schema.$schema;
    return {
      name: t.name,
      description: t.description || t.name,
      input_schema: schema,
    };
  });
  const functionDeclarations = toGeminiFunctionDeclarations(anthropicStyleTools);

  /**
   * Gemini history: array of { role: 'user'|'model', parts: [...] }
   */
  async function handleTurn({ text, session, history, onToolEvent }) {
    if (onToolEvent) toolEventSink = typeof onToolEvent === 'function' ? onToolEvent : null;
    history.push({
      role: 'user',
      parts: [{ text: redactPII(text) }],
    });

    const system = SYSTEM_PROMPT + phoneHint(session);
    // A live voice agent must never hang in silence: every LLM call and every
    // MCP tool call is wrapped in a timeout. On timeout we apologise to the
    // caller and end the turn cleanly instead of letting the call go dead.
    const llmTimeoutMs = 30_000;
    const toolTimeoutMs = 45_000;

    let response;
    try {
      response = await withTimeout(
        geminiGenerateContent({
          apiKey,
          model,
          body: {
            systemInstruction: { parts: [{ text: system }] },
            contents: truncateGeminiHistory(history),
            tools: [{ functionDeclarations }],
            // maxOutputTokens: 1024 was cutting off responses mid-sentence.
            // 4096 is safe for voice turns including tool-use reasoning.
            // temperature removed — agents should be deterministic; Gemini
            // 2.5-flash ignores it for thinking-enabled requests anyway.
            generationConfig: { maxOutputTokens: 4096 },
          },
        }),
        llmTimeoutMs,
        'gemini initial'
      );
    } catch (err) {
      history.pop(); // drop the user turn we pushed — caller gets an apology
      return recoveryText('apology');
    }

    let guard = 0;
    while (guard++ < 20) {
      const calls = extractGeminiFunctionCalls(response);
      if (calls.length === 0) break;

      const modelContent = response?.candidates?.[0]?.content;
      if (!modelContent) {
        logger.warn({ callSid: session?.callSid }, 'gemini: empty candidate during tool loop');
        break;
      }
      history.push(modelContent);

      const fnResponseParts = [];
      for (const call of calls) {
        logger.info({ tool: call.name, callSid: session?.callSid }, 'gemini tool_use');
        try {
          const result = await withTimeout(
            mcpClient.callTool({ name: call.name, arguments: call.args ?? {} }),
            toolTimeoutMs,
            `gemini tool:${call.name}`
          );
          const payload =
            result.structuredContent ??
            (result.content?.[0]?.text
              ? safeJson(result.content[0].text)
              : result.content);
          fnResponseParts.push({
            functionResponse: {
              name: call.name,
              response: { result: payload },
            },
          });
        } catch (err) {
          fnResponseParts.push({
            functionResponse: {
              name: call.name,
              response: { error: err.message },
            },
          });
        }
      }

      history.push({ role: 'user', parts: fnResponseParts });
      try {
        response = await withTimeout(
          geminiGenerateContent({
            apiKey,
            model,
            body: {
              systemInstruction: { parts: [{ text: system }] },
              contents: truncateGeminiHistory(history),
              tools: [{ functionDeclarations }],
              generationConfig: { maxOutputTokens: 4096 },
            },
          }),
          llmTimeoutMs,
          'gemini tool-loop followup'
        );
      } catch (err) {
        // The tool calls already ran — keep the conversation history intact
        // and tell the caller we could not finish summarising.
        logger.error(
          { err: err.message, callSid: session?.callSid, timeout: isTimeoutError(err) },
          'gemini followup failed after tool calls'
        );
        history.pop(); // remove the pending user functionResponse block
        return recoveryText('apology');
      }
    }

    const spoken = extractGeminiText(response);
    const finalContent = response?.candidates?.[0]?.content;
    if (finalContent) {
      history.push(finalContent);
    }
    return spoken || 'Maaf kijiye, main samajh nahi paayi. Phir se boliye?';
  }

  async function close() {
    await mcpClient.close();
    await mcpServer.close();
  }

  return {
    provider: 'gemini',
    handleTurn,
    close,
    tools: anthropicStyleTools,
  };
}

/**
 * Trim Gemini history to prevent context window overflow on long calls.
 * Gemini history entries are { role, parts } objects. The raw cut is adjusted
 * backwards via findSafeHistoryCut so we never orphan a model `functionCall`
 * without its user `functionResponse` (or vice versa) — Gemini rejects such
 * sequences with a 400.
 *
 * @param {Array} history
 * @param {number} maxEntries  max raw entries to keep (default: 12 turns * 3)
 * @returns {Array}
 */
function truncateGeminiHistory(history, maxEntries = 36) {
  if (history.length <= maxEntries) return history;
  const cut = findSafeHistoryCut(history, history.length - maxEntries);
  return history.slice(cut);
}
