/**
 * Gemini REST helpers (generateContent).
 * Verified live against gemini-2.5-flash with the project API key.
 * Docs: https://ai.google.dev/gemini-api/docs/function-calling
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * @param {object} opts
 * @param {string} opts.apiKey
 * @param {string} opts.model
 * @param {object} opts.body  generateContent request body
 * @param {typeof fetch} [opts.fetchImpl]
 */
export async function geminiGenerateContent({
  apiKey,
  model,
  body,
  fetchImpl = fetch,
  retries = 3,
}) {
  if (!apiKey) throw new Error('GEMINI_API_KEY required');
  // Auth: x-goog-api-key header (current Gemini docs). Query ?key= still works
  // but header is the recommended form: https://ai.google.dev/gemini-api/docs/api-key
  const url = `${BASE}/models/${model}:generateContent`;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;

    const msg = data?.error?.message || res.statusText;
    lastErr = new Error(`Gemini ${res.status}: ${msg}`);
    // Retry transient overload / rate limits.
    if ((res.status === 503 || res.status === 429) && attempt < retries) {
      const retryMatch = String(msg).match(/retry in ([\d.]+)/i);
      const waitMs = retryMatch
        ? Math.ceil(Number(retryMatch[1]) * 1000) + 500
        : 2000 * (attempt + 1);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

/** Convert Anthropic-style / MCP JSON Schema tools → Gemini functionDeclarations. */
export function toGeminiFunctionDeclarations(tools) {
  return tools.map((t) => {
    const schema = { ...(t.input_schema || t.inputSchema || {}) };
    delete schema.$schema;
    const properties = sanitizeGeminiProperties(schema.properties || {});
    const required = Array.isArray(schema.required)
      ? schema.required.filter((k) => properties[k])
      : [];
    const parameters = {
      type: 'OBJECT',
      properties,
    };
    if (required.length) parameters.required = required;
    return {
      name: t.name,
      description: t.description || t.name,
      parameters,
    };
  });
}

function sanitizeGeminiProperties(props) {
  const out = {};
  for (const [key, raw] of Object.entries(props)) {
    if (!raw || typeof raw !== 'object') continue;
    const p = { type: mapGeminiType(raw.type), description: raw.description };
    if (raw.enum) p.enum = raw.enum;
    if (raw.properties) p.properties = sanitizeGeminiProperties(raw.properties);
    if (Array.isArray(raw.required) && raw.required.length) p.required = raw.required;
    if (raw.items) {
      p.items = {
        type: mapGeminiType(raw.items.type),
        ...(raw.items.properties
          ? { properties: sanitizeGeminiProperties(raw.items.properties) }
          : {}),
      };
    }
    // Drop undefined description
    if (!p.description) delete p.description;
    out[key] = p;
  }
  return out;
}

function mapGeminiType(t) {
  const s = String(t || 'string').toLowerCase();
  if (s === 'object') return 'OBJECT';
  if (s === 'array') return 'ARRAY';
  if (s === 'number' || s === 'integer') return s === 'integer' ? 'INTEGER' : 'NUMBER';
  if (s === 'boolean') return 'BOOLEAN';
  return 'STRING';
}

export function extractGeminiText(response) {
  const parts = response?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text)
    .join(' ')
    .trim();
}

export function extractGeminiFunctionCalls(response) {
  const parts = response?.candidates?.[0]?.content?.parts || [];
  return parts
    .filter((p) => p.functionCall)
    .map((p) => ({
      name: p.functionCall.name,
      args: p.functionCall.args || {},
    }));
}
