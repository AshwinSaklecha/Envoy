import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { logger } from '../logger.js';
import {
  buildConnectUrl,
  buildStartMessage,
  buildTextMessage,
  buildCancelMessage,
  downsample24kTo8k,
} from './wire.js';
import { pcm16ToMuLaw } from '../audio/mulaw.js';

/**
 * Maya Research streaming TTS (WebSocket v2 protocol).
 *
 * Verified against docs.mayaresearch.ai (2026-08-08):
 *   - Connect to wss://tts.mayaresearch.ai/v1/tts/stream
 *   - Auth via Authorization: Bearer header
 *   - Send {"type":"start","v2":true,...} then read metadata
 *   - Send {"type":"text","context_id":"...", "text":"...", "continue":false}
 *   - Receive {"type":"audio","context_id":"...","audio":"<base64 PCM 24kHz>"}
 *   - Receive {"type":"end","context_id":"..."} when turn finishes
 *   - Barge-in: {"type":"cancel","context_id":"..."}
 *
 * Audio is 24 kHz PCM16 LE mono → downsampled to 8 kHz → mulaw for Twilio.
 *
 * Events emitted: 'open', 'audio' (Buffer of mulaw), 'final', 'error', 'close'
 * — same interface as Sarvam TTS so media-stream.js can use either.
 */
export function createMayaTts({
  apiKey,
  languageCode = 'hi-IN',
  voice = 'Ananya',
  WebSocketImpl = WebSocket,
} = {}) {
  if (!apiKey) throw new Error('MAYA_API_KEY required for TTS');

  const events = new EventEmitter();
  let ws = null;
  let closed = false;
  let configured = false;
  let turnCounter = 0;
  let activeContextId = null;

  function connect() {
    closed = false;
    configured = false;
    const url = buildConnectUrl();
    ws = new WebSocketImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    ws.on('open', () => {
      const startMsg = buildStartMessage({ voice, language: languageCode });
      ws.send(JSON.stringify(startMsg));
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
        logger.warn({ raw: String(raw).slice(0, 200) }, 'maya tts: non-json');
        return;
      }

      switch (msg.type) {
        case 'metadata':
          configured = true;
          events.emit('open');
          break;

        case 'audio':
          if (msg.audio && msg.context_id === activeContextId) {
            const pcm24k = Buffer.from(msg.audio, 'base64');
            if (pcm24k.length >= 6) {
              const pcm8k = downsample24kTo8k(pcm24k);
              const mulaw = pcm16ToMuLaw(pcm8k);
              events.emit('audio', mulaw);
            }
          }
          break;

        case 'end':
          if (msg.context_id === activeContextId) {
            activeContextId = null;
            events.emit('final');
          }
          break;

        case 'cancelled':
          if (msg.context_id === activeContextId) {
            activeContextId = null;
          }
          break;

        case 'error': {
          const errMsg = msg.message || msg.error || JSON.stringify(msg);
          logger.error({ err: errMsg }, 'maya tts server error');
          events.emit('error', new Error(errMsg));
          break;
        }

        case 'pong':
          break;

        default:
          events.emit('message', msg);
          break;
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
      turnCounter += 1;
      const contextId = `t${turnCounter}`;
      activeContextId = contextId;

      const textMsg = buildTextMessage({
        contextId,
        text,
        isFinal: true,
      });
      ws.send(JSON.stringify(textMsg));
    },

    ping() {
      if (ws?.readyState === WebSocketImpl.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    },

    close() {
      closed = true;
      configured = false;
      if (activeContextId && ws?.readyState === WebSocketImpl.OPEN) {
        try {
          ws.send(JSON.stringify(buildCancelMessage(activeContextId)));
        } catch {
          /* ignore */
        }
      }
      activeContextId = null;
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    },
  };
}
