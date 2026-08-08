import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { logger } from '../logger.js';
import {
  buildTtsConfigMessage,
  buildTtsConnectUrl,
  buildTtsFlushMessage,
  buildTtsTextMessage,
} from './wire.js';

/**
 * Sarvam streaming TTS (bulbul:v3).
 * Wire format verified against docs.sarvam.ai (Firecrawl scrape 2026-08-06).
 * Barge-in: close socket (no server-side cancel) + Twilio clear.
 */
export function createSarvamTts({
  apiKey,
  languageCode = 'hi-IN',
  speaker = 'shubh',
  sampleRate = 8000,
  WebSocketImpl = WebSocket,
} = {}) {
  if (!apiKey) throw new Error('SARVAM_API_KEY required for TTS');

  const events = new EventEmitter();
  let ws = null;
  let closed = false;
  let configured = false;

  function connect() {
    closed = false;
    configured = false;
    const url = buildTtsConnectUrl();
    ws = new WebSocketImpl(url, {
      headers: { 'Api-Subscription-Key': apiKey },
    });

    ws.on('open', () => {
      ws.send(
        JSON.stringify(
          buildTtsConfigMessage({ languageCode, speaker, sampleRate })
        )
      );
      configured = true;
      events.emit('open');
    });

    ws.on('error', (err) => events.emit('error', err));
    ws.on('close', (code, reason) => {
      closed = true;
      events.emit('close', { code, reason: reason?.toString?.() ?? '' });
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        logger.warn({ raw: String(raw).slice(0, 200) }, 'tts: non-json message');
        return;
      }
      if (msg.type === 'error') {
        const errMsg = msg.data?.message || JSON.stringify(msg.data || msg);
        logger.error({ err: errMsg }, 'tts server error');
        events.emit('error', new Error(errMsg));
        return;
      }
      if (msg.type === 'audio' && msg.data?.audio) {
        events.emit('audio', Buffer.from(msg.data.audio, 'base64'));
      } else if (msg.type === 'events' || msg.type === 'event') {
        events.emit('event', msg.data);
        if (msg.data?.event_type === 'final') events.emit('final');
      } else {
        events.emit('message', msg);
      }
    });
  }

  return {
    events,
    connect,
    get configured() {
      return configured;
    },
    speak(text) {
      if (!ws || ws.readyState !== WebSocketImpl.OPEN || closed) {
        throw new Error('TTS socket not open');
      }
      ws.send(JSON.stringify(buildTtsTextMessage(text)));
      ws.send(JSON.stringify(buildTtsFlushMessage()));
    },
    ping() {
      if (ws?.readyState === WebSocketImpl.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    },
    close() {
      closed = true;
      configured = false;
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    },
  };
}
