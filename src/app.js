import express from 'express';
import { validateRequest } from 'twilio/lib/webhooks/webhooks.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { mediaStreamTwiml, streamUrlFromPublicBase } from './voice/twiml.js';
import {
  downloadTwilioMedia,
  normalizeWhatsAppPhone,
} from './whatsapp/twilio-media.js';


/**
 * HTTP app (Twilio webhooks). WebSocket upgrade is attached in server.js.
 *
 * @param {object} opts
 * @param {() => object} [opts.getIntegrations]
 * @param {ReturnType<import('./whatsapp/media-store.js').createMediaStore>} [opts.mediaStore]
 * @param {object} [opts.twilioCredentials]  { accountSid, authToken }
 */
export function createApp({
  getIntegrations,
  mediaStore = null,
  twilioCredentials = null,
  handleAgentTurn = null,
} = {}) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/public', express.static('public'));

  /**
   * Verify the X-Twilio-Signature header on webhook POSTs. When Twilio
   * credentials are configured this rejects forged requests outright (403).
   * When they are absent (config-less tests / no Twilio key) it logs a warning
   * and allows the request through, keeping the app startable without keys.
   *
   * @param {import('express').Request} req
   * @returns {boolean} true if the request is NOT from Twilio
   */
  const twilioSignatureInvalid = (() => {
    const authToken = twilioCredentials?.authToken || '';
    if (!authToken) {
      logger.warn('Twilio webhook signature validation disabled — no auth token configured');
      return null;
    }
    const baseUrl = config.publicWebhookUrl
      ? String(config.publicWebhookUrl).replace(/\/+$/, '')
      : null;
    return (req) => {
      // Twilio signs the full URL it was configured with. Prefer the public
      // base URL (which is what Twilio is pointed at via ngrok); fall back to
      // the request's own protocol/host/port when it is unavailable.
      const url = baseUrl
        ? `${baseUrl}${req.originalUrl}`
        : `${req.protocol}://${req.get('host')}${req.originalUrl}`;
      const signature = req.header('X-Twilio-Signature');
      return !signature || !validateRequest(authToken, signature, url, req.body || {});
    };
  })();

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'envoy',
      integrations: getIntegrations ? getIntegrations() : undefined,
    });
  });

  /**
   * Text turn against the live orchestrator (same MCP + WhatsApp media store
   * as voice). Used for no-call demos / smoke chats.
   * POST { phone, text, sessionId? }
   */
  app.post('/agent/turn', async (req, res) => {
    try {
      if (!handleAgentTurn) {
        res.status(503).json({ ok: false, error: 'orchestrator not ready' });
        return;
      }
      const phone = String(req.body.phone || '').trim();
      const text = String(req.body.text || '').trim();
      const sessionId = String(req.body.sessionId || `demo_${phone || 'anon'}`).trim();
      if (!phone || !text) {
        res.status(400).json({ ok: false, error: 'phone and text required' });
        return;
      }
      const reply = await handleAgentTurn({ phone, text, sessionId });
      res.json({ ok: true, sessionId, reply });
    } catch (err) {
      logger.error({ err: err.message }, 'agent turn failed');
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  /**
   * Twilio voice webhook — return TwiML that opens a bidirectional Media Stream.
   */
  app.post('/voice/inbound', (req, res) => {
    try {
      if (twilioSignatureInvalid?.(req)) {
        logger.warn({ path: req.originalUrl }, 'rejected unsigned/forged voice webhook');
        res.status(403).type('text/plain').send('Invalid Twilio signature');
        return;
      }
      if (!config.publicWebhookUrl) {
        logger.error('PUBLIC_WEBHOOK_URL missing — cannot build Media Stream URL');
        res.status(500).type('text/plain').send('PUBLIC_WEBHOOK_URL not configured');
        return;
      }
      const streamUrl = streamUrlFromPublicBase(config.publicWebhookUrl);
      const twiml = mediaStreamTwiml({
        streamUrl,
        parameters: {
          from: req.body.From || '',
          to: req.body.To || '',
          callSid: req.body.CallSid || '',
        },
      });
      logger.info(
        { callSid: req.body.CallSid, from: req.body.From },
        'inbound call → media stream'
      );
      res.type('text/xml').send(twiml);
    } catch (err) {
      logger.error({ err: err.message }, 'inbound voice webhook failed');
      res.status(500).type('text/plain').send('error');
    }
  });

  /**
   * Twilio WhatsApp webhook — store inbound media for the voice agent to fetch.
   */
  app.post('/whatsapp/inbound', async (req, res) => {
    const empty = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
    try {
      if (twilioSignatureInvalid?.(req)) {
        logger.warn({ path: req.originalUrl }, 'rejected unsigned/forged whatsapp webhook');
        res.status(403).type('text/plain').send('Invalid Twilio signature');
        return;
      }
      const phone = normalizeWhatsAppPhone(req.body.From);
      const numMedia = Number(req.body.NumMedia || 0);
      const bodyText = (req.body.Body || '').trim();

      if (numMedia > 0 && mediaStore && twilioCredentials) {
        const mediaUrl = req.body.MediaUrl0;
        const declaredType = req.body.MediaContentType0 || 'application/octet-stream';
        const { buffer, contentType } = await downloadTwilioMedia({
          mediaUrl,
          accountSid: twilioCredentials.accountSid,
          authToken: twilioCredentials.authToken,
        });
        mediaStore.save(phone, buffer, contentType || declaredType);
        logger.info({ phone, contentType: contentType || declaredType }, 'whatsapp media ingested');
      } else if (numMedia > 0) {
        logger.warn(
          { phone, hasStore: Boolean(mediaStore) },
          'whatsapp media received but store/credentials missing'
        );
      } else if (bodyText) {
        logger.info({ phone, bodyLen: bodyText.length }, 'whatsapp text received');
      }

      res.type('text/xml').send(empty);
    } catch (err) {
      logger.error({ err: err.message }, 'whatsapp inbound failed');
      res.type('text/xml').send(empty);
    }
  });

  /**
   * Twilio outbound-call Answer URL — Envoy calling the user back.
   * Same Media Stream path as inbound; custom params carry case context.
   */
  app.post('/voice/outbound', (req, res) => {
    try {
      if (twilioSignatureInvalid?.(req)) {
        logger.warn({ path: req.originalUrl }, 'rejected unsigned/forged outbound webhook');
        res.status(403).type('text/plain').send('Invalid Twilio signature');
        return;
      }
      if (!config.publicWebhookUrl) {
        res.status(500).type('text/plain').send('PUBLIC_WEBHOOK_URL not configured');
        return;
      }
      const streamUrl = streamUrlFromPublicBase(config.publicWebhookUrl);
      const twiml = mediaStreamTwiml({
        streamUrl,
        parameters: {
          from: req.body.To || '', // we called them; their number is To
          to: req.body.From || '',
          callSid: req.body.CallSid || '',
          direction: 'outbound',
          caseId: req.query.caseId || req.body.caseId || '',
          reason: req.query.reason || req.body.reason || 'status_update',
        },
      });
      logger.info(
        { callSid: req.body.CallSid, to: req.body.To, caseId: req.query.caseId },
        'outbound callback → media stream'
      );
      res.type('text/xml').send(twiml);
    } catch (err) {
      logger.error({ err: err.message }, 'outbound voice webhook failed');
      res.status(500).type('text/plain').send('error');
    }
  });

  return app;
}
