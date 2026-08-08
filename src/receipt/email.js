/**
 * Email receipts via Resend HTTP API.
 * Docs: https://resend.com/docs/api-reference/emails/send-email
 *
 * When RESEND_API_KEY is missing, returns an honest failure — never pretends
 * an email was sent.
 */

/**
 * @param {object} opts
 * @param {string|null} opts.apiKey
 * @param {string} opts.from
 * @param {typeof fetch} [opts.fetchImpl]
 */
export function createEmailSender({ apiKey = null, from, fetchImpl = fetch } = {}) {
  return {
    configured: Boolean(apiKey),

    /**
     * @param {{ to: string, subject: string, text: string }} msg
     */
    async send({ to, subject, text }) {
      if (!apiKey) {
        return {
          ok: false,
          error: 'RESEND_API_KEY not set. Email was NOT sent.',
        };
      }
      if (!to || !subject || !text) {
        return { ok: false, error: 'to, subject, and text are required' };
      }

      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          text,
        }),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: `Resend error ${res.status}: ${body.message || res.statusText}`,
        };
      }
      return { ok: true, id: body.id ?? null };
    },
  };
}

/** Build a plain-text receipt (spoken + email/WhatsApp friendly). */
export function formatFilingReceipt({
  name = null,
  kind,
  reference_no,
  summary = null,
  filed_at = null,
}) {
  const lines = [
    'Envoy Action Receipt',
    '────────────────────',
    name ? `Name: ${name}` : null,
    `Type: ${kind}`,
    `Reference: ${reference_no}`,
    summary ? `Summary: ${summary}` : null,
    filed_at ? `Completed at: ${filed_at}` : null,
    '',
    'Keep this reference number to track your request.',
    'Envoy is always here to assist you.',
  ];
  return lines.filter((l) => l != null).join('\n');
}
