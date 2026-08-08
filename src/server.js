import http from 'node:http';
import { WebSocketServer } from 'ws';
import Twilio from 'twilio';
import { createApp } from './app.js';
import { config, configuredIntegrations } from './config.js';
import { logger } from './logger.js';
import { openDb } from './db/index.js';
import { createConsentStore } from './session/consent.js';
import { attachMediaStream } from './voice/media-stream.js';
import { createDemoScript } from './voice/demo-script.js';
import { createSarvamStt } from './sarvam/stt.js';
import { createSarvamTts } from './sarvam/tts.js';
import { createMayaTts } from './maya/tts.js';
import { createMediaStore } from './whatsapp/media-store.js';
import { createWebcmdRunner } from './portal/webcmd.js';
import { createEmailSender, formatFilingReceipt } from './receipt/email.js';
import { createWhatsAppSender } from './receipt/whatsapp.js';
import { createOutboundCaller } from './notify/outbound.js';

/**
 * Boot Envoy. Voice Media Streams work only when Anthropic + Sarvam + Twilio
 * keys and PUBLIC_WEBHOOK_URL are set. /health always works.
 */
async function main() {
  const integrations = configuredIntegrations();
  logger.info({ integrations }, 'envoy starting');

  let db = null;
  const consent = createConsentStore();
  const mediaStore = createMediaStore();
  /** @type {Map<string, Array>} */
  const callHistories = new Map();
  let orchestrator = null;

  if (integrations.encryptionKey) {
    db = openDb({ encryptionKey: config.security.encryptionKey });
    logger.info('database open');
  } else {
    logger.warn('ENVOY_ENCRYPTION_KEY missing — memory/case tools disabled until set');
  }

  const whatsapp = integrations.twilio
    ? createWhatsAppSender({
        accountSid: config.twilio.accountSid,
        authToken: config.twilio.authToken,
        fromWhatsApp: config.twilio.whatsappNumber,
      })
    : null;

  const webcmd = createWebcmdRunner({ session: config.browser.webcmdSession });

  const twilioClient = integrations.twilio
    ? Twilio(config.twilio.accountSid, config.twilio.authToken)
    : null;
  /** End a live call. Used by demo mode to hang up after the goodbye line plays. */
  const hangupCall = twilioClient
    ? (callSid) => twilioClient.calls(callSid).update({ status: 'completed' })
    : null;

  const receipt = {
    sendEmail: createEmailSender({
      apiKey: config.resend.apiKey,
      from: config.resend.from,
    }).send,
    format: formatFilingReceipt,
  };

  const notify =
    integrations.twilio && config.publicWebhookUrl && config.twilio.phoneNumber
      ? createOutboundCaller({
          accountSid: config.twilio.accountSid,
          authToken: config.twilio.authToken,
          fromNumber: config.twilio.phoneNumber,
          publicWebhookUrl: config.publicWebhookUrl,
        })
      : null;

  if ((integrations.anthropic || integrations.gemini) && db) {
    const { createOrchestrator } = await import('./orchestrator/index.js');
    orchestrator = await createOrchestrator({
      db,
      consent,
      mediaStore,
      whatsapp,
      receipt,
      notify,
      webcmd,
    });
    logger.info(
      {
        llm: orchestrator.provider,
        whatsapp: Boolean(whatsapp?.configured),
        email: Boolean(config.resend.apiKey),
        outbound: Boolean(notify?.configured),
      },
      'orchestrator ready'
    );
  }

  const twilioCredentials = integrations.twilio
    ? {
        accountSid: config.twilio.accountSid,
        authToken: config.twilio.authToken,
      }
    : null;

  const app = createApp({
    getIntegrations: configuredIntegrations,
    mediaStore,
    twilioCredentials,
    handleAgentTurn: orchestrator
      ? async ({ phone, text, sessionId }) => {
          const key = sessionId || phone;
          if (!callHistories.has(key)) callHistories.set(key, []);
          const history = callHistories.get(key);
          return orchestrator.handleTurn({
            text,
            session: {
              from: phone,
              callSid: sessionId,
              language: config.defaultLanguage,
            },
            history,
          });
        }
      : null,
  });
  const server = http.createServer(app);

  const wss = new WebSocketServer({ server, path: '/media-stream' });
  wss.on('connection', (ws) => {
    if (!integrations.sarvam || !orchestrator) {
      logger.error('Media Stream connection rejected — Sarvam STT/orchestrator not configured');
      ws.close(1013, 'voice stack not configured');
      return;
    }

    // Fresh script instance per call so its step counter starts at 0 every time.
    const demoScript = config.demoMode
      ? createDemoScript({ webcmd, whatsapp, db, hangup: hangupCall, upi: config.upi })
      : null;
    if (demoScript) {
      logger.warn({ callSid: ws?.callSid }, 'DEMO_MODE is on — call flow is hardcoded, not driven by Claude');
    }

    let callKey = null;
    const { cleanup, getSession } = attachMediaStream({
      twilioWs: ws,
      defaultLanguage: config.defaultLanguage,
      demoMode: Boolean(demoScript),
      greetingText: demoScript?.greeting,
      deps: {
        createStt: ({ languageCode }) =>
          createSarvamStt({
            apiKey: config.sarvam.apiKey,
            languageCode: languageCode || config.defaultLanguage,
            sampleRate: 8000,
          }),
        createTts: ({ languageCode }) =>
          integrations.maya
            ? createMayaTts({
                apiKey: config.maya.apiKey,
                languageCode: languageCode || config.defaultLanguage,
                voice: config.maya.ttsVoice,
              })
            : createSarvamTts({
                apiKey: config.sarvam.apiKey,
                languageCode: languageCode || config.defaultLanguage,
                sampleRate: 8000,
              }),
        handleTurn: async ({ text, session }) => {
          callKey = session.callSid || 'unknown';
          if (demoScript) return demoScript.handleTurn({ text, session });
          if (!callHistories.has(callKey)) callHistories.set(callKey, []);
          const history = callHistories.get(callKey);
          return orchestrator.handleTurn({ text, session, history });
        },
      },
    });

    // Clean up call history when the call ends to prevent memory leaks.
    // Keep a small rolling window (last 50 calls) as a safety net.
    ws.on('close', () => {
      if (callKey) {
        // Delay deletion slightly to allow any in-flight tool calls to finish.
        setTimeout(() => callHistories.delete(callKey), 5000);
      }
      // Hard cap: if map grows beyond 50 entries, evict oldest.
      if (callHistories.size > 50) {
        const firstKey = callHistories.keys().next().value;
        callHistories.delete(firstKey);
      }
    });
  });

  server.listen(config.port, () => {
    logger.info({ port: config.port }, 'envoy listening');
    if (!config.publicWebhookUrl) {
      logger.warn(
        'Set PUBLIC_WEBHOOK_URL (ngrok https URL) then point Twilio voice webhook to /voice/inbound, WhatsApp to /whatsapp/inbound'
      );
    }
  });

  const shutdown = async () => {
    logger.info('shutting down');
    wss.close();
    server.close();
    await orchestrator?.close();
    mediaStore.clear();
    db?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error({ err: err.message, stack: err.stack }, 'fatal');
  process.exit(1);
});
