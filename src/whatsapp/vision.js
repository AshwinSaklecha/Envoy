import Anthropic from '@anthropic-ai/sdk';
import { redactPII } from '../logger.js';
import { geminiGenerateContent, extractGeminiText } from '../llm/gemini.js';

const IDENTITY_DOC_TYPES = new Set([
  'aadhaar', 'pan', 'passport', 'voter_id', 'driving_license',
]);

const EXTRACT_PROMPT = `Extract fields from this document or image. Identify what type of document it is and extract all relevant fields.
Return ONLY valid JSON with keys:
  name (string|null),
  address (string|null),
  document_type (string, e.g. 'aadhaar', 'pan', 'passport', 'invoice', 'receipt', 'letter', 'other'),
  document_id (string|null, any ID/reference number found),
  date (string|null, any relevant date),
  other_fields (object|null, any other relevant fields found)
If a field is unreadable, use null. Do not invent values.`;

/**
 * Extract identity fields from a document image/PDF.
 * Uses Claude when ANTHROPIC_API_KEY is set; otherwise Gemini.
 *
 * @param {object} opts
 * @param {Buffer} opts.imageBuffer
 * @param {string} [opts.mediaType]
 * @param {string} [opts.anthropicApiKey]
 * @param {string} [opts.anthropicModel]
 * @param {string} [opts.geminiApiKey]
 * @param {string} [opts.geminiModel]
 */
export async function extractDocumentFields({
  imageBuffer,
  mediaType = 'image/jpeg',
  anthropicApiKey = process.env.ANTHROPIC_API_KEY,
  anthropicModel = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5',
  geminiApiKey = process.env.GEMINI_API_KEY,
  geminiModel = process.env.GEMINI_MODEL || 'gemini-2.5-flash',
}) {
  const mime = normalizeMime(mediaType);
  let text;

  if (anthropicApiKey?.trim()) {
    text = await extractWithClaude({
      apiKey: anthropicApiKey.trim(),
      model: anthropicModel,
      imageBuffer,
      mime,
    });
  } else if (geminiApiKey?.trim()) {
    text = await extractWithGemini({
      apiKey: geminiApiKey.trim(),
      model: geminiModel,
      imageBuffer,
      mime,
    });
  } else {
    throw new Error('No vision provider: set ANTHROPIC_API_KEY or GEMINI_API_KEY');
  }

  const fields = parseJsonObject(text);
  const docType = fields.document_type ?? 'other';
  const isIdentity = IDENTITY_DOC_TYPES.has(docType);

  return {
    fields: {
      name: fields.name ?? null,
      address: fields.address ?? null,
      document_type: docType,
      document_id: fields.document_id ?? null,
      date: fields.date ?? null,
      other_fields: fields.other_fields ?? null,
    },
    sensitiveId: isIdentity ? (fields.document_id ?? null) : null,
    spokenSummary: buildSpokenSummary(fields),
    logSafe: redactPII(JSON.stringify(fields)),
    provider: anthropicApiKey?.trim() ? 'anthropic' : 'gemini',
  };
}

async function extractWithClaude({ apiKey, model, imageBuffer, mime }) {
  if (!mime.startsWith('image/')) {
    throw new Error(
      `Claude vision path expects an image mime type; got ${mime}. Convert PDF to image or use Gemini.`
    );
  }
  const anthropic = new Anthropic({ apiKey });
  const response = await anthropic.messages.create({
    model,
    max_tokens: 2000,
    // claude-sonnet-5: Adaptive Thinking is ON by default — disable for
    // vision extraction (latency + token budget; structured JSON output).
    // temperature/top_p must NOT be set on claude-sonnet-5 (returns 400).
    thinking: { type: 'disabled' },
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: mime,
              data: imageBuffer.toString('base64'),
            },
          },
          { type: 'text', text: EXTRACT_PROMPT },
        ],
      },
    ],
  });
  return response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

async function extractWithGemini({ apiKey, model, imageBuffer, mime }) {
  const response = await geminiGenerateContent({
    apiKey,
    model,
    retries: 4,
    body: {
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: mime,
                data: imageBuffer.toString('base64'),
              },
            },
            { text: EXTRACT_PROMPT },
          ],
        },
      ],
      generationConfig: {
        maxOutputTokens: 800,
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    },
  });
  return extractGeminiText(response);
}

function normalizeMime(mediaType) {
  if (!mediaType) return 'image/jpeg';
  if (mediaType === 'application/pdf' || mediaType.endsWith('pdf')) {
    return 'application/pdf';
  }
  if (mediaType.startsWith('image/')) return mediaType;
  return 'image/jpeg';
}

function buildSpokenSummary(fields) {
  const parts = [];
  const docType = fields.document_type ?? 'document';
  if (fields.name) {
    parts.push(`I found a ${docType} for ${fields.name}`);
  } else {
    parts.push(`I found a ${docType}`);
  }
  if (fields.document_id) parts.push(`ID: ${fields.document_id}`);
  if (fields.address) parts.push(`Address on file`);
  if (fields.date) parts.push(`Date: ${fields.date}`);
  return parts.length
    ? parts.join('. ') + '. Is that correct?'
    : 'I could not read the document clearly. Please send a sharper photo.';
}

function parseJsonObject(text) {
  if (!text || !String(text).trim()) {
    throw new Error('Vision response empty');
  }
  const cleaned = String(text)
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('Vision response did not contain JSON');
    return JSON.parse(match[0]);
  }
}
