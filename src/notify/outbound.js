import twilio from 'twilio';
import { streamUrlFromPublicBase } from '../voice/twiml.js';

/**
 * Outbound notify — Envoy calls the user back (status change / deadline).
 * Docs: https://www.twilio.com/docs/voice/api/call-resource
 *
 * Places a Call whose Answer URL hits our /voice/outbound webhook, which
 * then opens the same Media Stream voice loop.
 *
 * @param {object} opts
 * @param {string} opts.accountSid
 * @param {string} opts.authToken
 * @param {string} opts.fromNumber  Twilio voice number E.164
 * @param {string} opts.publicWebhookUrl
 * @param {object} [opts.client]
 */
export function createOutboundCaller({
  accountSid,
  authToken,
  fromNumber,
  publicWebhookUrl,
  client = null,
} = {}) {
  const twilioClient =
    client ||
    (accountSid && authToken ? twilio(accountSid, authToken) : null);

  return {
    configured: Boolean(twilioClient && fromNumber && publicWebhookUrl),

    /**
     * @param {{ phone: string, caseId?: number|string, reason?: string }} args
     */
    async callUser({ phone, caseId = null, reason = 'status_update' }) {
      if (!twilioClient || !fromNumber) {
        return {
          ok: false,
          error: 'Twilio voice not configured. Outbound call was NOT placed.',
        };
      }
      if (!publicWebhookUrl) {
        return {
          ok: false,
          error: 'PUBLIC_WEBHOOK_URL missing. Outbound call was NOT placed.',
        };
      }

      const url = new URL('/voice/outbound', publicWebhookUrl);
      if (caseId != null) url.searchParams.set('caseId', String(caseId));
      url.searchParams.set('reason', reason);

      try {
        const call = await twilioClient.calls.create({
          to: phone,
          from: fromNumber,
          url: url.toString(),
          method: 'POST',
        });
        return { ok: true, sid: call.sid, status: call.status };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    /** Helper for tests / diagnostics — the Media Stream URL the call will use. */
    mediaStreamUrl() {
      if (!publicWebhookUrl) return null;
      return streamUrlFromPublicBase(publicWebhookUrl);
    },
  };
}
