import { createClaudeOrchestrator } from './claude.js';
import { createGeminiOrchestrator } from './gemini.js';

/**
 * Pick the orchestrator without narrowing product scope.
 *
 * Priority (hackathon-ready):
 *   1. Anthropic/Claude  — if ANTHROPIC_API_KEY is set (production / demo day)
 *   2. Gemini            — temporary free stand-in for local build
 *
 * Same MCP tools, same consent/case/portal behaviour either way.
 */
export async function createOrchestrator(deps = {}) {
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();

  if (anthropicKey) {
    return createClaudeOrchestrator({
      ...deps,
      apiKey: anthropicKey,
      model: process.env.ANTHROPIC_MODEL?.trim() || 'claude-sonnet-5',
    });
  }

  if (geminiKey) {
    return createGeminiOrchestrator({
      ...deps,
      apiKey: geminiKey,
      model: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    });
  }

  throw new Error(
    'No LLM key configured. Set ANTHROPIC_API_KEY (preferred) or GEMINI_API_KEY (temporary).'
  );
}

export function resolveLlmProviderName() {
  if (process.env.ANTHROPIC_API_KEY?.trim()) return 'anthropic';
  if (process.env.GEMINI_API_KEY?.trim()) return 'gemini';
  return 'none';
}
