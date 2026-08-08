/**
 * TwiML helpers for Twilio Programmable Voice.
 *
 * Bidirectional Media Streams require <Connect><Stream> (NOT bare <Stream>).
 * Source: https://www.twilio.com/docs/voice/media-streams
 */

/**
 * @param {object} opts
 * @param {string} opts.streamUrl  wss://…/media-stream
 * @param {Record<string,string>} [opts.parameters]  custom params echoed in start message
 */
export function mediaStreamTwiml({ streamUrl, parameters = {} }) {
  if (!streamUrl || !streamUrl.startsWith('wss://')) {
    throw new Error(`Media Stream URL must be wss://, got: ${streamUrl}`);
  }
  const paramsXml = Object.entries(parameters)
    .map(
      ([name, value]) =>
        `      <Parameter name="${escapeXml(name)}" value="${escapeXml(String(value))}" />`
    )
    .join('\n');

  // <Pause length="1"> bridges the 1-2 s gap between TwiML response and the
  // first TTS audio frame from the WebSocket (STT connect + greeting render).
  // Without it the caller hears dead silence and may hang up thinking it failed.
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Pause length="1" />
  <Connect>
    <Stream url="${escapeXml(streamUrl)}">
${paramsXml}
    </Stream>
  </Connect>
</Response>`;
}

/** Outbound call: brief say then connect to the same Media Stream. */
export function outboundCallbackTwiml({ streamUrl, sayText, language = 'hi-IN' }) {
  const voice = language.startsWith('hi') ? 'Polly.Aditi' : 'Polly.Joanna';
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say language="${escapeXml(language)}" voice="${voice}">${escapeXml(sayText)}</Say>
  <Connect>
    <Stream url="${escapeXml(streamUrl)}" />
  </Connect>
</Response>`;
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Build the wss Media Stream URL from the public HTTPS webhook base.
 * Twilio requires wss:// — http/https bases are rewritten.
 */
export function streamUrlFromPublicBase(publicWebhookUrl, path = '/media-stream') {
  if (!publicWebhookUrl) {
    throw new Error('PUBLIC_WEBHOOK_URL is not set');
  }
  const u = new URL(publicWebhookUrl);
  u.protocol = 'wss:';
  u.pathname = path;
  u.search = '';
  u.hash = '';
  return u.toString();
}
