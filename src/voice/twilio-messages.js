/**
 * Twilio Media Streams outbound message builders.
 * Source: https://www.twilio.com/docs/voice/media-streams/websocket-messages
 *
 * Outbound audio MUST be base64 mulaw/8000, headerless, sent as text JSON frames.
 */

export function twilioMediaMessage(streamSid, mulawBuf) {
  return JSON.stringify({
    event: 'media',
    streamSid,
    media: { payload: Buffer.from(mulawBuf).toString('base64') },
  });
}

/** Mark lets us know when Twilio finished playing buffered audio. */
export function twilioMarkMessage(streamSid, name = 'envoy-turn-end') {
  return JSON.stringify({
    event: 'mark',
    streamSid,
    mark: { name },
  });
}

/** Clear flushes Twilio's outbound audio buffer — used for barge-in. */
export function twilioClearMessage(streamSid) {
  return JSON.stringify({
    event: 'clear',
    streamSid,
  });
}
