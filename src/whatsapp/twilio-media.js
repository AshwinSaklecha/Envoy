/**
 * Download inbound Twilio WhatsApp media.
 * Source: Twilio docs — MediaUrl0 requires Basic auth (AccountSid:AuthToken)
 * when "Enforce HTTP Auth on Media URLs" is enabled (recommended).
 *
 * @param {object} opts
 * @param {string} opts.mediaUrl
 * @param {string} opts.accountSid
 * @param {string} opts.authToken
 * @param {typeof fetch} [opts.fetchImpl]
 */
export async function downloadTwilioMedia({
  mediaUrl,
  accountSid,
  authToken,
  fetchImpl = fetch,
}) {
  if (!mediaUrl) throw new Error('mediaUrl required');
  const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const res = await fetchImpl(mediaUrl, {
    headers: { Authorization: `Basic ${auth}` },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`Twilio media download failed: ${res.status} ${res.statusText}`);
  }
  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const arrayBuffer = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType,
  };
}

/**
 * Normalize Twilio WhatsApp "From" field to E.164-ish phone.
 * Incoming is typically "whatsapp:+9198…"
 */
export function normalizeWhatsAppPhone(from) {
  if (!from) return '';
  return String(from).replace(/^whatsapp:/i, '').trim();
}
