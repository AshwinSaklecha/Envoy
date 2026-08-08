import twilio from 'twilio';
import { normalizeWhatsAppPhone } from '../whatsapp/twilio-media.js';

/**
 * Twilio WhatsApp sender.
 * Docs: https://www.twilio.com/docs/whatsapp/api
 *
 * Sandbox: user must join with the join code first. Outside the 24h window
 * free-form text may require an approved template — we send free-form and
 * surface Twilio errors honestly.
 *
 * @param {object} opts
 * @param {string} opts.accountSid
 * @param {string} opts.authToken
 * @param {string} opts.fromWhatsApp  e.g. whatsapp:+14155238886
 * @param {object} [opts.client]      injectable Twilio client for tests
 */
export function createWhatsAppSender({
  accountSid,
  authToken,
  fromWhatsApp,
  client = null,
} = {}) {
  const twilioClient =
    client ||
    (accountSid && authToken ? twilio(accountSid, authToken) : null);

  return {
    configured: Boolean(twilioClient && fromWhatsApp),

    async sendMessage(phone, text, mediaUrl = null) {
      if (!twilioClient || !fromWhatsApp) {
        return {
          ok: false,
          error: 'Twilio WhatsApp not configured. Message was NOT sent.',
        };
      }
      const to = phone.startsWith('whatsapp:')
        ? phone
        : `whatsapp:${normalizeWhatsAppPhone(phone)}`;

      try {
        const msgOptions = {
          from: fromWhatsApp.startsWith('whatsapp:')
            ? fromWhatsApp
            : `whatsapp:${fromWhatsApp}`,
          to,
          body: text,
        };
        if (mediaUrl) {
          msgOptions.mediaUrl = [mediaUrl];
        }
        const msg = await twilioClient.messages.create(msgOptions);
        return { ok: true, sid: msg.sid, status: msg.status };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },
  };
}
