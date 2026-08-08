import pino from 'pino';
import { config } from './config.js';

/**
 * PII-redacting logger. We must never write raw sensitive IDs, OTPs,
 * or full document contents to logs.
 *
 * Two layers of defense:
 *  1. pino's `redact` for known structured field paths.
 *  2. `redactPII()` helper for free-text strings before they enter a log line.
 */

const REDACT_PATHS = [
  'sensitive_id',
  'sensitiveId',
  'document_id',
  'documentId',
  'otp',
  'password',
  'auth_token',
  'authToken',
  '*.sensitive_id',
  '*.sensitiveId',
  '*.document_id',
  '*.documentId',
  '*.otp',
  '*.password',
];

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },
  transport:
    process.env.NODE_ENV === 'production'
      ? undefined
      : {
          target: 'pino/file',
          options: { destination: 1 }, // stdout, no pretty dep required
        },
});

// 12-digit sensitive ID patterns (optionally space/hyphen grouped as 4-4-4).
const SENSITIVE_ID_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
// Standalone 4-8 digit OTP-ish sequences are context dependent; we only mask
// explicit "OTP <digits>" patterns to avoid nuking legitimate numbers.
const OTP_RE = /\b(otp|code|pin)\b[:\s-]*\d{3,8}\b/gi;

/** Redact PII from a free-text string before logging or storing. */
export function redactPII(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(SENSITIVE_ID_RE, 'XXXX-XXXX-XXXX')
    .replace(OTP_RE, (m) => m.replace(/\d+$/, '****'));
}

/** Mask a sensitive ID to last-4 for read-back / display. */
export function maskSensitiveId(id) {
  if (!id) return '';
  const digits = String(id).replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `XXXX-XXXX-${digits.slice(-4)}`;
}
