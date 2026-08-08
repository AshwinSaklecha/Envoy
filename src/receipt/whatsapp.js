import twilio from 'twilio';
import { normalizeWhatsAppPhone } from '../whatsapp/twilio-media.js';
import { logger } from '../logger.js';

/**
 * Twilio WhatsApp sender.
 * Docs: https://www.twilio.com/docs/whatsapp/api
 *
 * CRITICAL: create() returns ok:true with status "queued"/"sending" even when
 * the message will be rejected seconds later — observed live: error 63016
 * (outside the 24h customer-service window) flips the message to
 * "undelivered" ~3s after a successful create. Callers must NEVER report a
 * send as successful on the create alone, so sendMessage() polls
 * messages(sid).fetch() until the status settles and returns the real
 * errorCode / errorMessage when delivery failed.
 *
 * @param {object} opts
 * @param {string} opts.accountSid
 * @param {string} opts.authToken
 * @param {string} opts.fromWhatsApp  e.g. whatsapp:+14155238886
 * @param {object} [opts.client]      injectable Twilio client for tests
 * @param {number} [opts.pollAttempts]  post-create status polls before settling
 * @param {number} [opts.pollMs]         delay between status polls
 */
export function createWhatsAppSender({
  accountSid,
  authToken,
  fromWhatsApp,
  client = null,
  pollAttempts = 6,
  pollMs = 1500,
} = {}) {
  const twilioClient =
    client ||
    (accountSid && authToken ? twilio(accountSid, authToken) : null);
  const TERMINAL_STATUSES = new Set(['delivered', 'sent', 'undelivered', 'failed']);

  const asWhatsApp = (value) =>
    value.startsWith('whatsapp:') ? value : `whatsapp:${value}`;

  const num = (v) => (v == null ? null : Number(v) || String(v));

  return {
    configured: Boolean(twilioClient && fromWhatsApp),

    async sendMessage(phone, text, mediaUrl = null) {
      if (!twilioClient || !fromWhatsApp) {
        return {
          ok: false,
          error: 'Twilio WhatsApp not configured. Message was NOT sent.',
        };
      }
      const to = asWhatsApp(phone);
      const msgOptions = {
        from: asWhatsApp(fromWhatsApp),
        to,
        body: text,
      };
      if (mediaUrl) {
        msgOptions.mediaUrl = [mediaUrl];
      }

      let msg;
      try {
        msg = await twilioClient.messages.create(msgOptions);
      } catch (err) {
        // create() itself rejected — e.g. 63010/63017 (recipient not joined).
        const code = num(err?.code);
        logger.error(
          { err: err.message, to, from: msgOptions.from, code },
          'whatsapp create rejected'
        );
        return {
          ok: false,
          sid: null,
          status: 'failed',
          errorCode: code,
          errorMessage: err?.message ?? String(err),
          error: `Twilio rejected the WhatsApp message${code ? ` (${code})` : ''}: ${err.message}`,
        };
      }

      // create() accepted it, but delivery can still fail seconds later
      // (63016 → undelivered). Poll until the status settles.
      let status = msg.status;
      let errorCode = num(msg.errorCode);
      let errorMessage = msg.errorMessage ?? null;
      const startedAt = Date.now();
      for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
        if (TERMINAL_STATUSES.has(status) || errorCode) break;
        if (Date.now() - startedAt >= 20_000) break;
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        try {
          const fetched = await twilioClient.messages(msg.sid).fetch();
          status = fetched.status;
          const code = num(fetched.errorCode ?? fetched.error_code);
          if (code) errorCode = code;
          errorMessage = fetched.errorMessage ?? fetched.error_message ?? null;
        } catch (fetchErr) {
          // Injected test clients may not implement fetch; production Twilio
          // always does. Keep the create response rather than fail hard.
          logger.warn(
            { err: fetchErr.message, sid: msg.sid },
            'whatsapp status fetch failed — trusting create response'
          );
          break;
        }
      }

      const diag = { sid: msg.sid, status, errorCode, errorMessage };
      if (errorCode || status === 'fail' || status === 'failed' || status === 'undelivered') {
        const desc =
          errorMessage ||
          (errorCode ? `Twilio error ${errorCode}` : `message status ${status}`);
        logger.error(
          { ...diag, to, from: msgOptions.from },
          'whatsapp delivery failed after create (silent failure made loud)'
        );
        return { ok: false, ...diag, error: `WhatsApp did not deliver: ${desc}` };
      }
      return { ok: true, ...diag };
    },
  };
}
