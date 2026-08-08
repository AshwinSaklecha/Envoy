import 'dotenv/config';

/**
 * Central, validated configuration. Fail loud on missing essentials *only* when
 * the relevant subsystem is actually used — so individual chunks can be tested
 * in isolation without every key present.
 */

function required(name) {
  const v = process.env[name];
  if (!v || v.trim() === '') {
    throw new Error(
      `Missing required environment variable: ${name}. ` +
        `Copy .env.example to .env and fill it in.`
    );
  }
  return v.trim();
}

function optional(name, fallback = undefined) {
  const v = process.env[name];
  return v && v.trim() !== '' ? v.trim() : fallback;
}

export const config = {
  port: Number(optional('PORT', '3000')),
  logLevel: optional('LOG_LEVEL', 'info'),
  defaultLanguage: optional('DEFAULT_LANGUAGE', 'hi-IN'),
  publicWebhookUrl: optional('PUBLIC_WEBHOOK_URL'),

  anthropic: {
    get apiKey() {
      return required('ANTHROPIC_API_KEY');
    },
    model: optional('ANTHROPIC_MODEL', 'claude-sonnet-5'),
    get configured() {
      return Boolean(optional('ANTHROPIC_API_KEY'));
    },
  },

  gemini: {
    get apiKey() {
      return required('GEMINI_API_KEY');
    },
    model: optional('GEMINI_MODEL', 'gemini-2.5-flash'),
    get configured() {
      return Boolean(optional('GEMINI_API_KEY'));
    },
  },

  twilio: {
    get accountSid() {
      return required('TWILIO_ACCOUNT_SID');
    },
    get authToken() {
      return required('TWILIO_AUTH_TOKEN');
    },
    phoneNumber: optional('TWILIO_PHONE_NUMBER'),
    whatsappNumber: optional('TWILIO_WHATSAPP_NUMBER'),
  },

  maya: {
    apiKey: optional('MAYA_API_KEY'),
    ttsVoice: optional('MAYA_TTS_VOICE', 'Ananya'),
  },

  sarvam: {
    get apiKey() {
      return required('SARVAM_API_KEY');
    },
  },

  resend: {
    apiKey: optional('RESEND_API_KEY'),
    from: optional('RESEND_FROM', 'Envoy <onboarding@resend.dev>'),
  },

  security: {
    get encryptionKey() {
      return required('ENVOY_ENCRYPTION_KEY');
    },
  },

  browser: {
    webcmdSession: optional('WEBCMD_SESSION', 'envoy'),
  },

  /** Payee for the UPI links sent after an order is confirmed. */
  upi: {
    vpa: optional('UPI_VPA', 'ashwin@upi'),
    payeeName: optional('UPI_PAYEE_NAME', 'Envoy Orders'),
  },

  /**
   * Scripted-demo mode: bypasses the LLM entirely and drives a fixed call
   * flow (voice/demo-script.js) so a timed recording never derails on a
   * mis-transcription. Real Zepto/WhatsApp actions still happen — only the
   * spoken lines and the turn-taking are hardcoded.
   */
  demoMode: optional('DEMO_MODE', 'false').toLowerCase() === 'true',

};

/** Which optional integrations are configured (for startup diagnostics). */
export function configuredIntegrations() {
  return {
    anthropic: Boolean(optional('ANTHROPIC_API_KEY')),
    gemini: Boolean(optional('GEMINI_API_KEY')),
    twilio: Boolean(optional('TWILIO_ACCOUNT_SID') && optional('TWILIO_AUTH_TOKEN')),
    maya: Boolean(optional('MAYA_API_KEY')),
    sarvam: Boolean(optional('SARVAM_API_KEY')),
    resend: Boolean(optional('RESEND_API_KEY')),
    encryptionKey: Boolean(optional('ENVOY_ENCRYPTION_KEY')),
    publicWebhookUrl: Boolean(optional('PUBLIC_WEBHOOK_URL')),
    llmProvider: optional('ANTHROPIC_API_KEY')
      ? 'anthropic'
      : optional('GEMINI_API_KEY')
        ? 'gemini'
        : 'none',
  };
}
