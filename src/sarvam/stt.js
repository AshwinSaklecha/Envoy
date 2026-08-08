import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { logger } from '../logger.js';
import { buildSttAudioMessage, buildSttConnectUrl } from './wire.js';

/**
 * Sarvam streaming STT (saaras:v3).
 *
 * Twilio delivers ~20ms μ-law frames. Sarvam VAD/STT needs larger WAV chunks —
 * live probe (2026-08-06): 20ms frames → silence; ~250ms batches → transcripts.
 */
export function createSarvamStt({
  apiKey,
  languageCode = 'unknown',
  /** Telephony capture rate (8 kHz). Wire layer upsamples to 16 kHz WAV. */
  sampleRate = 8000,
  /** Accumulate this many ms of PCM before sending one WAV message. */
  batchMs = 250,
  WebSocketImpl = WebSocket,
} = {}) {
  if (!apiKey) throw new Error('SARVAM_API_KEY required for STT');

  const events = new EventEmitter();
  let ws = null;
  let closed = false;
  /** @type {Buffer[]} */
  const pending = [];
  let pendingBytes = 0;
  let flushTimer = null;
  const batchBytes = Math.floor(sampleRate * (batchMs / 1000) * 2); // PCM16 mono

  function connect() {
    const url = buildSttConnectUrl({ languageCode, sampleRate: 16000 });
    ws = new WebSocketImpl(url, {
      headers: { 'Api-Subscription-Key': apiKey },
    });

    ws.on('open', () => events.emit('open'));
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
        logger.warn({ raw: String(raw).slice(0, 200) }, 'stt: non-json message');
        return;
      }
      if (msg.type === 'error') {
        const errMsg = msg.data?.message || JSON.stringify(msg.data || msg);
        logger.error({ err: errMsg }, 'stt server error');
        events.emit('error', new Error(errMsg));
        return;
      }
      if (msg.type === 'events' && msg.data?.signal_type) {
        const signal = String(msg.data.signal_type).toUpperCase();
        events.emit('vad', signal);
        if (signal === 'START_SPEECH' || signal === 'SPEECH_START') {
          events.emit('start_speech');
        }
        if (signal === 'END_SPEECH' || signal === 'SPEECH_END') {
          events.emit('end_speech');
        }
      } else if (msg.type === 'data') {
        events.emit('transcript', {
          transcript: msg.data?.transcript ?? '',
          language: msg.data?.language_code ?? null,
          raw: msg.data,
        });
      } else {
        // Surface unexpected frames so live demos aren't silent mystery.
        logger.debug({ type: msg.type, keys: Object.keys(msg) }, 'stt: unhandled frame');
        events.emit('message', msg);
      }
    });
  }

  function flushPending() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!pendingBytes || !ws || ws.readyState !== WebSocketImpl.OPEN || closed) {
      pending.length = 0;
      pendingBytes = 0;
      return;
    }
    const pcm = Buffer.concat(pending, pendingBytes);
    pending.length = 0;
    pendingBytes = 0;
    ws.send(JSON.stringify(buildSttAudioMessage(pcm, sampleRate)));
  }

  function scheduleFlush() {
    if (flushTimer) return;
    // Don't wait forever if speech ends mid-batch.
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPending();
    }, batchMs);
  }

  return {
    events,
    connect,
    sendAudio(pcm16) {
      if (!ws || ws.readyState !== WebSocketImpl.OPEN || closed) return;
      const buf = Buffer.from(pcm16);
      pending.push(buf);
      pendingBytes += buf.length;
      if (pendingBytes >= batchBytes) {
        flushPending();
      } else {
        scheduleFlush();
      }
    },
    /** Force remaining audio out (e.g. before close). */
    flush: flushPending,
    close() {
      flushPending();
      closed = true;
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    },
  };
}
