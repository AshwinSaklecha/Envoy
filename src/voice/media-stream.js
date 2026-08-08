import { muLawToPcm16 } from '../audio/mulaw.js';
import { createCallSession } from './session.js';
import {
  twilioClearMessage,
  twilioMarkMessage,
  twilioMediaMessage,
} from './twilio-messages.js';
import {
  correctBrandNames,
  isUsableTranscript,
  PINNABLE_LANGUAGES,
  resolvePinnedLanguage,
} from './transcript.js';
import { logger, redactPII } from '../logger.js';
import { createFillerPicker, FILLER_PHRASES } from '../notify/tts-filler.js';
import { isTimeoutError, recoveryText } from '../orchestrator/prompt.js';
import { createVad } from './vad.js';

const DEFAULT_GREETING =
  "Hi, this is Envoy, your personal assistant. How can I help you today?";

/** How long to wait before playing a filler while the orchestrator thinks. */
const FILLER_START_DELAY_MS = 3500;
/** Gap between filler phrases while a long tool chain is still running. */
const FILLER_GAP_MS = 8500;
/**
 * If a turn (LLM + tools) exceeds this, prepend a one-time apology before the
 * final reply so the caller knows it is still working.
 */
const SLOW_TURN_APOLOGY_MS = 35_000;
/**
 * A transcript arriving this soon after a flush is the tail of the utterance we
 * just processed, not a new one.
 */
const TRAILING_TRANSCRIPT_MS = 1200;
/** Cap STT reconnect attempts so a dead provider can't spin the loop forever. */
const STT_RECONNECT_MAX_ATTEMPTS = 3;
const STT_RECONNECT_BACKOFF_MS = 800;
/**
 * Barge-in is hair-triggered while the agent speaks, so on a line that echoes
 * the agent's own TTS back it can fire on nothing. A barge-in that carries no
 * words at all is the signature of that. After this many in a row we drop back
 * to the normal start threshold, so a hot line degrades into "hard to
 * interrupt" instead of "cuts itself off mid-sentence, forever".
 */
const BARGE_IN_ECHO_STRIKES = 2;

/**
 * Wire a Twilio Media Streams WebSocket to STT / orchestrator / TTS.
 *
 * @param {object} opts
 * @param {import('ws').WebSocket} opts.twilioWs
 * @param {object} opts.deps
 * @param {() => ReturnType<import('../sarvam/stt.js').createSarvamStt>} opts.deps.createStt
 * @param {() => ReturnType<import('../sarvam/tts.js').createSarvamTts>} opts.deps.createTts
 * @param {(turn: {text: string, session: object}) => Promise<string>} opts.deps.handleTurn
 * @param {string} [opts.defaultLanguage]
 * @param {number} [opts.flushDelayMs]
 * @param {string|null} [opts.greetingText]
 * @param {number} [opts.fillerStartDelayMs]
 * @param {number} [opts.fillerGapMs]
 * @param {number} [opts.slowTurnApologyMs]
 */
export function attachMediaStream({
  twilioWs,
  deps,
  defaultLanguage = 'en-IN',
  // Grace period after the caller stops speaking, to catch trailing transcripts
  // that Sarvam delivers slightly after the audio ends.
  flushDelayMs = 700,
  greetingText = DEFAULT_GREETING,
  /**
   * Local VAD tuning — see voice/vad.js. Callers naturally pause ~1s between
   * clauses ("Hi, this is Ashwin." … "Open Zepto for me."), and ending the
   * utterance there truncates the request, so wait longer than feels necessary.
   */
  vadSilenceMs = 1200,
  /**
   * Interrupting the agent must be easier than starting a normal turn: a false
   * barge-in costs a beat of silence, a missed one means the agent talks over
   * the caller. Looser than the turn-start defaults in voice/vad.js (3 frames /
   * 2.2x). Does NOT touch vadSilenceMs — end-of-turn stays deliberately slow.
   */
  vadBargeInStartFrames = 2,
  vadBargeInMarginRatio = 1.5,
  trailingTranscriptMs = TRAILING_TRANSCRIPT_MS,
  fillerStartDelayMs = FILLER_START_DELAY_MS,
  fillerGapMs = FILLER_GAP_MS,
  slowTurnApologyMs = SLOW_TURN_APOLOGY_MS,
  sttReconnectBackoffMs = STT_RECONNECT_BACKOFF_MS,
  sttReconnectMaxAttempts = STT_RECONNECT_MAX_ATTEMPTS,
  /**
   * Scripted-demo mode: advance on every caller speech-end regardless of what
   * STT actually transcribed. `deps.handleTurn` is expected to ignore `text`
   * and drive a fixed step sequence — see voice/demo-script.js. This exists
   * because live STT is not reliable enough to gate a timed demo on.
   */
  demoMode = false,
}) {
  let session = null;
  let stt = null;
  let tts = null;
  let handlingTurn = false;
  let turnSeq = 0;
  let sttReady = false;
  /** @type {Buffer[]} */
  const pendingAudio = [];
  let flushTimer = null;
  /** Language pinned after first hi-IN / en-IN detection. */
  let pinnedLanguage = null;
  /** Reconnect STT on pinned language after current utterance ends. */
  let pendingSttReconnect = false;
  /** User speech deferred while LLM/TTS is busy (non-barge path). */
  let deferredUserText = '';
  /**
   * Local VAD over Twilio frames. Provider VAD proved unreliable on live calls,
   * and without a speech-end signal the loop cannot tell a mid-sentence pause
   * from a finished utterance.
   */
  const vad = createVad({
    silenceMs: vadSilenceMs,
    bargeInStartFrames: vadBargeInStartFrames,
    bargeInMarginRatio: vadBargeInMarginRatio,
  });
  /** True while the caller is audibly speaking (local VAD). */
  let userSpeaking = false;
  /** Timestamp of the last transcript flush, for trailing-fragment detection. */
  let lastFlushAt = 0;
  /** Set on barge-in, cleared once we see whether it carried any words. */
  let bargeInAwaitingWords = false;
  /** Consecutive barge-ins that produced no transcript (suspected echo). */
  let bargeInEchoStrikes = 0;

  // ── Filler-utterance state ───────────────────────────────────────────
  const fillerPicker = createFillerPicker(FILLER_PHRASES);
  /** Bumped every time the filler chain is cancelled; guards stale handlers. */
  let fillerChainId = 0;
  let fillerTimer = null;
  /** TTS instance currently speaking a filler phrase. */
  let activeFillerTts = null;

  // ── STT reconnect state ──────────────────────────────────────────────
  let sttReconnectAttempts = 0;
  let sttReconnectTimer = null;

  function sendToTwilio(objOrString) {
    if (twilioWs.readyState === 1 /* OPEN */) {
      twilioWs.send(typeof objOrString === 'string' ? objOrString : JSON.stringify(objOrString));
    }
  }

  /** Drop any in-flight filler TTS instance. */
  function discardFillerTts() {
    try {
      activeFillerTts?.close();
    } catch {
      /* ignore */
    }
    activeFillerTts = null;
  }

  /**
   * Cancel the filler chain: bump the token so every pending timer/handler is
   * inert, clear the timer, and close the filler TTS. Does NOT clear the
   * Twilio audio buffer — call stopSpeaking for that.
   */
  function stopFillerChain() {
    fillerChainId += 1;
    if (fillerTimer) {
      clearTimeout(fillerTimer);
      fillerTimer = null;
    }
    discardFillerTts();
  }

  /**
   * Speak a short filler phrase over TTS so the caller never sits in dead air.
   * On completion (or error) the chain re-arms itself via ensureFillerScheduled.
   */
  function emitFillerPhrase(phrase, turnId, chainId) {
    if (!phrase || !session || session.state === 'closed') return;
    if (chainId !== fillerChainId || turnId !== turnSeq) return;
    discardFillerTts(); // close any previous filler instance still lingering

    const fillerTts = deps.createTts({ languageCode: session.language });
    activeFillerTts = fillerTts;
    const generation = session.beginSpeaking();

    const onAudio = (mulawBuf) => {
      if (chainId !== fillerChainId || turnId !== turnSeq) return;
      if (session.speakingGeneration !== generation) return;
      sendToTwilio(twilioMediaMessage(session.streamSid, mulawBuf));
    };
    const onDone = () => {
      if (activeFillerTts === fillerTts) activeFillerTts = null;
      if (chainId !== fillerChainId) return;
      if (turnId === turnSeq) session.finishSpeaking(generation);
      if (turnId === turnSeq) ensureFillerScheduled(turnId, fillerGapMs);
    };

    fillerTts.events.on('audio', onAudio);
    fillerTts.events.on('final', onDone);
    fillerTts.events.on('close', onDone);
    fillerTts.events.on('error', onDone);
    fillerTts.connect();
    fillerTts.events.once('open', () => {
      if (chainId !== fillerChainId || turnId !== turnSeq || activeFillerTts !== fillerTts) {
        try {
          fillerTts.close();
        } catch {
          /* ignore */
        }
        return;
      }
      try {
        fillerTts.speak(phrase);
      } catch {
        onDone();
      }
    });
  }

  /**
   * Schedule the next filler phrase (if none is pending) after delayMs. The
   * phrase itself is picked when the timer fires so the picker's throttle is
   * respected.
   */
  function ensureFillerScheduled(turnId, delayMs) {
    if (fillerTimer) return;
    if (!session || session.state === 'closed') return;
    if (turnId !== turnSeq) return;
    const chainId = fillerChainId;
    fillerTimer = setTimeout(() => {
      fillerTimer = null;
      if (chainId !== fillerChainId || turnId !== turnSeq || session.state === 'closed') {
        return;
      }
      const phrase = fillerPicker.next();
      if (!phrase) {
        // picker throttle — retry shortly
        ensureFillerScheduled(turnId, 900);
        return;
      }
      emitFillerPhrase(phrase, turnId, chainId);
    }, delayMs);
  }

  function stopSpeaking({ reason }) {
    if (!session) return;
    logger.info({ callSid: session.callSid, reason }, 'barge-in / stop speaking');
    stopFillerChain();
    sendToTwilio(twilioClearMessage(session.streamSid));
    try {
      tts?.close();
    } catch {
      /* ignore */
    }
    tts = null;
  }

  function scheduleTranscriptFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!session || session.state === 'closed') return;
      const text = correctBrandNames(session.takeTranscript());
      lastFlushAt = Date.now();
      // Judge the last barge-in: words mean the caller really did interrupt,
      // nothing at all means we most likely tripped on the agent's own echo.
      if (bargeInAwaitingWords) {
        bargeInAwaitingWords = false;
        if (text && isUsableTranscript(text)) {
          bargeInEchoStrikes = 0;
        } else if (++bargeInEchoStrikes >= BARGE_IN_ECHO_STRIKES) {
          vad.setBargeInSensitivity(false);
          logger.warn(
            { callSid: session.callSid, strikes: bargeInEchoStrikes },
            'barge-in kept firing on silence — reverting to normal vad sensitivity'
          );
        }
      }
      if (!text) {
        logger.info({ callSid: session.callSid }, 'end_speech with empty transcript');
        return;
      }
      if (!isUsableTranscript(text)) {
        logger.info(
          { callSid: session.callSid, text: redactPII(text) },
          'discarded unusable transcript'
        );
        return;
      }
      // While a turn is still in flight, keep only the newest utterance. Older
      // fragments are stale by the time the agent is free, and replaying them
      // made the agent answer questions the caller had already moved past.
      if (handlingTurn || session.state === 'speaking') {
        deferredUserText = text;
        logger.info(
          { callSid: session.callSid, deferred: redactPII(deferredUserText) },
          'deferred user turn while busy'
        );
        return;
      }
      // Language-pin reconnect used to wait only on VAD end_speech — do it here
      // too so silence-flush path still upgrades the STT socket.
      if (pendingSttReconnect && pinnedLanguage) {
        pendingSttReconnect = false;
        reconnectSttPinned(pinnedLanguage);
      }
      runTurn(text);
    }, flushDelayMs);
  }

  /**
   * Demo mode's equivalent of scheduleTranscriptFlush: advances the fixed
   * script on a timer after the caller stops talking, whatever (if anything)
   * STT produced. The heard text is still captured and logged for visibility
   * on the recording, but never gates whether the step fires.
   */
  function scheduleDemoAdvance() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!session || session.state === 'closed') return;
      if (handlingTurn || session.state === 'speaking') return;
      const heard = correctBrandNames(session.takeTranscript());
      lastFlushAt = Date.now();
      logger.info(
        { callSid: session.callSid, heard: redactPII(heard) },
        'demo mode: advancing script regardless of transcript'
      );
      runTurn(heard || '[demo: unheard]', { force: true });
    }, flushDelayMs);
  }

  async function speakUtterance(reply, turnId, { fillers = true } = {}) {
    if (!reply || !session || session.state === 'closed') return;
    if (turnId !== turnSeq) return;

    // Stop any filler chain now — the real reply is about to be produced.
    stopFillerChain();
    tts?.close();
    tts = deps.createTts({ languageCode: session.language });

    // Guard: session may have closed between LLM finish and here (call hung up).
    if (session.state === 'closed') return;
    // The speaking generation is captured when the socket actually opens, NOT
    // here. A filler phrase emitted while the reply TTS is still connecting
    // calls beginSpeaking() and bumps the generation — if we captured an early
    // generation, every real reply audio frame would be dropped as stale.
    let generation = -1;
    let started = false;

    if (fillers) {
      // If the reply audio is slow to arrive (TTS connect + render), keep a
      // filler scheduled so the caller never hears dead air. Any filler that
      // fired during connect is stopped at open() in startSpeaking() below.
      ensureFillerScheduled(turnId, fillerStartDelayMs);
    }

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn) => (arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        fn(arg);
      };
      const startSpeaking = () => {
        if (started) return;
        started = true;
        stopFillerChain();
        if (turnId !== turnSeq) return;
        generation = session.beginSpeaking();
      };
      const onAudio = (mulawBuf) => {
        // If metadata/open was slow but audio arrived, still enter speaking.
        if (generation < 0) startSpeaking();
        if (generation < 0) return;
        if (session.speakingGeneration !== generation) return;
        if (turnId !== turnSeq) return;
        stopFillerChain();
        sendToTwilio(twilioMediaMessage(session.streamSid, mulawBuf));
      };
      const onFinal = finish(() => {
        cleanupListeners();
        stopFillerChain();
        if (turnId === turnSeq && generation >= 0) {
          sendToTwilio(twilioMarkMessage(session.streamSid));
          session.finishSpeaking(generation);
        }
        resolve();
      });
      const onError = finish((err) => {
        cleanupListeners();
        stopFillerChain();
        // Never leave the session stuck in 'speaking' — a later turn would be
        // deferred forever otherwise.
        if (turnId === turnSeq && generation >= 0) session.finishSpeaking(generation);
        reject(err);
      });
      const onClose = finish(() => {
        cleanupListeners();
        stopFillerChain();
        if (turnId === turnSeq && generation >= 0) session.finishSpeaking(generation);
        resolve();
      });
      function cleanupListeners() {
        tts?.events.off('audio', onAudio);
        tts?.events.off('final', onFinal);
        tts?.events.off('error', onError);
        tts?.events.off('close', onClose);
      }
      // Maya (and flaky providers) sometimes stream audio but never send
      // `final`/`end` — without this the session stays "speaking" forever.
      const safetyTimer = setTimeout(() => {
        logger.warn(
          { callSid: session?.callSid, turnId },
          'tts safety timeout — forcing finishSpeaking'
        );
        onFinal();
      }, 20_000);
      // A stuck provider shouldn't be the reason the process stays alive.
      safetyTimer.unref?.();
      tts.events.on('audio', onAudio);
      tts.events.on('final', onFinal);
      tts.events.on('error', onError);
      tts.events.on('close', onClose);
      tts.connect();
      tts.events.once('open', () => {
        try {
          if (turnId !== turnSeq) {
            tts.close();
            onClose();
            return;
          }
          startSpeaking();
          if (generation < 0) {
            // Session was closed between connect and open.
            onClose();
            return;
          }
          tts.speak(reply);
        } catch (err) {
          onError(err);
        }
      });
    });
  }

  /**
   * Caller started talking (local VAD). While the agent is speaking this is a
   * barge-in: stop the audio immediately so the caller is never talked over.
   */
  function onLocalSpeechStart() {
    if (!session || session.state === 'closed') return;
    userSpeaking = true;
    // The caller demonstrably began a new utterance, so nothing arriving from
    // here on is a leftover tail of the previous one.
    lastFlushAt = 0;
    // A new utterance supersedes anything we queued from earlier fragments.
    deferredUserText = '';
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const { bargedIn } = session.onStartSpeech();
    logger.info({ callSid: session.callSid, bargedIn }, 'speech start (local vad)');
    // A scripted demo must never drop a step. Barge-in invalidates the in-flight
    // turn, which silently skipped script steps (the caller reached the end of
    // the script without ever getting a payment link), so let the agent finish.
    if (bargedIn && !demoMode) {
      // Invalidate the in-flight turn so its reply is discarded on arrival.
      turnSeq += 1;
      handlingTurn = false;
      bargeInAwaitingWords = true;
      stopSpeaking({ reason: 'barge-in' });
    }
  }

  /** Caller went quiet long enough to treat the utterance as complete. */
  function onLocalSpeechEnd() {
    if (!session || session.state === 'closed') return;
    userSpeaking = false;
    session.onEndSpeech();
    logger.info(
      { callSid: session.callSid, pending: redactPII(session.peekTranscript()) },
      'speech end (local vad)'
    );
    if (demoMode) {
      scheduleDemoAdvance();
      return;
    }
    scheduleTranscriptFlush();
    if (pendingSttReconnect && pinnedLanguage) {
      pendingSttReconnect = false;
      reconnectSttPinned(pinnedLanguage);
    }
  }

  async function greet() {
    if (!greetingText || !session || session.state === 'closed') return;
    const turnId = turnSeq;
    try {
      logger.info({ callSid: session.callSid }, 'playing greeting');
      await speakUtterance(greetingText, turnId, { fillers: false });
    } catch (err) {
      logger.error({ err: err.message, callSid: session?.callSid }, 'greeting failed');
    }
  }

  async function runTurn(text, { force = false } = {}) {
    if (!text || handlingTurn || !session || session.state === 'closed') return;
    if (!force && !isUsableTranscript(text)) return;
    handlingTurn = true;
    const turnId = ++turnSeq;
    const startedAt = Date.now();
    logger.info(
      { callSid: session.callSid, text: redactPII(text), turnId },
      'user turn'
    );

    // If the orchestrator takes a while, keep the caller company instead of
    // letting the line sit in silence.
    ensureFillerScheduled(turnId, fillerStartDelayMs);

    try {
      let reply = await deps.handleTurn({ text, session });
      if (turnId !== turnSeq || !reply || session.state === 'closed') return;
      const elapsed = Date.now() - startedAt;
      if (elapsed > slowTurnApologyMs) {
        logger.info(
          { callSid: session.callSid, elapsedMs: elapsed },
          'slow turn — prepending patience message'
        );
        reply = `${recoveryText('timeout')} ${reply}`;
      }
      logger.info(
        { callSid: session.callSid, replyLen: reply.length, turnId },
        'agent reply → speaking'
      );
      await speakUtterance(reply, turnId);
    } catch (err) {
      const wasTimeout = isTimeoutError(err);
      logger.error(
        { err: err.message, callSid: session?.callSid, timeout: wasTimeout },
        'turn failed'
      );
      // Never leave the caller in dead air — speak a recovery line.
      const recovery = wasTimeout ? recoveryText('timeout') : recoveryText('tool_error');
      try {
        if (turnId === turnSeq && session?.state !== 'closed') {
          await speakUtterance(recovery, turnId);
        }
      } catch (speakErr) {
        logger.error({ err: speakErr.message }, 'recovery utterance failed');
      }
    } finally {
      if (turnId === turnSeq) handlingTurn = false;
      // Drain one deferred utterance after the agent finishes.
      if (deferredUserText && turnId === turnSeq && session?.state !== 'closed') {
        const next = deferredUserText;
        deferredUserText = '';
        queueMicrotask(() => {
          runTurn(next).catch(() => {});
        });
      }
    }
  }

  /** Reconnect the STT socket after an unexpected provider-side close. */
  function scheduleSttReconnect() {
    if (!session || session.state === 'closed') return;
    if (pendingSttReconnect) return; // language-pin reconnect already queued
    if (sttReconnectAttempts >= sttReconnectMaxAttempts) {
      logger.error(
        { callSid: session.callSid },
        'stt reconnect attempts exhausted — treating the rest of the call as deaf'
      );
      return;
    }
    sttReconnectAttempts += 1;
    const delayMs = sttReconnectBackoffMs * sttReconnectAttempts;
    logger.info(
      { callSid: session.callSid, attempt: sttReconnectAttempts, delayMs },
      'scheduling stt reconnect'
    );
    if (sttReconnectTimer) clearTimeout(sttReconnectTimer);
    sttReconnectTimer = setTimeout(() => {
      sttReconnectTimer = null;
      if (!session || session.state === 'closed') return;
      try {
        stt?.close();
      } catch {
        /* ignore */
      }
      sttReady = false;
      stt = deps.createStt({ languageCode: pinnedLanguage || 'unknown' });
      wireStt(stt);
      stt.connect();
    }, delayMs);
  }

  /**
   * Wire STT event handlers. Re-used when we reconnect after language pin
   * or after an unexpected socket close.
   */
  function wireStt(sttInstance) {
    sttInstance.events.on('open', () => {
      sttReady = true;
      logger.info(
        { callSid: session.callSid, language: pinnedLanguage || 'unknown' },
        'stt open'
      );
      for (const buf of pendingAudio) sttInstance.sendAudio(buf);
      pendingAudio.length = 0;
    });
    sttInstance.events.on('close', ({ code, reason }) => {
      // Ignore closes from sockets that are no longer the active STT instance
      // (e.g. the one we replaced during a language-pin reconnect) — otherwise
      // a zombie close would schedule a second reconnect while a healthy socket
      // is already up.
      if (sttInstance !== stt) return;
      sttReady = false;
      logger.warn({ callSid: session?.callSid, code, reason }, 'stt closed');
      scheduleSttReconnect();
    });
    // Provider VAD is advisory only — local VAD (voice/vad.js) drives turn
    // boundaries and barge-in, because Sarvam's signals did not arrive at all
    // on live calls. Acting on both would double-fire turn transitions.
    sttInstance.events.on('start_speech', () => {
      logger.debug({ callSid: session?.callSid }, 'provider start_speech (ignored)');
    });
    sttInstance.events.on('end_speech', () => {
      logger.debug({ callSid: session?.callSid }, 'provider end_speech (ignored)');
    });
    sttInstance.events.on('transcript', ({ transcript, language }) => {
      if (!isUsableTranscript(transcript)) {
        logger.info(
          {
            callSid: session.callSid,
            text: redactPII(transcript),
            language,
          },
          'ignored garbage transcript'
        );
        return;
      }

      // Once a language is pinned, reject transcripts from a DIFFERENT pinnable
      // language — these are STT hallucinations / background noise in another
      // language (observed live: en-IN call getting kn-IN fragments appended).
      // We only filter when language is known and differs from the pin.
      if (
        pinnedLanguage &&
        language &&
        language !== pinnedLanguage &&
        PINNABLE_LANGUAGES.has(language)
      ) {
        logger.info(
          { callSid: session.callSid, pinned: pinnedLanguage, detected: language },
          'dropped cross-language transcript fragment (language mismatch after pin)'
        );
        return;
      }

      const nextLang = resolvePinnedLanguage(language, session.language);
      if (language && PINNABLE_LANGUAGES.has(language) && !pinnedLanguage) {
        pinnedLanguage = language;
        pendingSttReconnect = true;
        session.setLanguage(language);
        logger.info({ callSid: session.callSid, language }, 'stt language pinned');
      } else if (PINNABLE_LANGUAGES.has(nextLang)) {
        session.setLanguage(nextLang);
      }

      // Sarvam delivers a transcript up to ~1s after the audio, so the tail of
      // an utterance can land after we already flushed it. Without this guard
      // that remnant becomes a second turn and the agent answers a fragment of
      // the sentence it just replied to.
      if (!userSpeaking && Date.now() - lastFlushAt < trailingTranscriptMs) {
        // Keep the words but do not start a turn with them: when VAD ends an
        // utterance a beat early, this fragment is the tail the caller actually
        // said, so discarding it loses the request (live: "Zepto" vanished from
        // "open Zepto for me"). Buffering lets it lead the next turn instead.
        session.pushTranscript(transcript);
        logger.info(
          { callSid: session.callSid, text: redactPII(transcript) },
          'buffered trailing transcript for the next turn'
        );
        return;
      }

      session.pushTranscript(transcript);
      logger.info(
        {
          callSid: session.callSid,
          text: redactPII(transcript),
          language: session.language,
        },
        'stt transcript'
      );
      // Only flush once local VAD says the caller has actually stopped. While
      // they are still speaking, keep accumulating so one sentence stays one
      // turn instead of becoming several competing turns. The fallback flush
      // here also keeps the loop alive if VAD misses a quiet caller entirely.
      if (!userSpeaking) scheduleTranscriptFlush();
    });
    sttInstance.events.on('vad', (signal) => {
      logger.info({ callSid: session?.callSid, signal }, 'stt vad');
    });
    sttInstance.events.on('error', (err) => {
      logger.error({ err: err.message }, 'stt error');
    });
  }

  function reconnectSttPinned(languageCode) {
    if (!deps.createStt || !session) return;
    try {
      stt?.close();
    } catch {
      /* ignore */
    }
    sttReady = false;
    stt = deps.createStt({ languageCode });
    wireStt(stt);
    stt.connect();
  }

  twilioWs.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.event) {
      case 'connected':
        logger.info('twilio media stream connected');
        break;

      case 'start': {
        const start = msg.start || {};
        session = createCallSession({
          callSid: start.callSid,
          streamSid: msg.streamSid || start.streamSid,
          from: start.customParameters?.from || start.from || 'unknown',
          to: start.customParameters?.to || start.to || 'unknown',
          language: defaultLanguage,
          direction: start.customParameters?.direction || 'inbound',
          reason: start.customParameters?.reason || '',
        });
        sttReady = false;
        pendingAudio.length = 0;
        pinnedLanguage = null;
        deferredUserText = '';
        sttReconnectAttempts = 0;
        userSpeaking = false;
        bargeInAwaitingWords = false;
        bargeInEchoStrikes = 0;
        vad.reset();
        stopFillerChain();
        stt = deps.createStt({ languageCode: 'unknown' });
        wireStt(stt);
        stt.connect();
        logger.info(
          { callSid: session.callSid, from: session.from },
          'call session started'
        );
        queueMicrotask(() => {
          greet().catch(() => {});
        });
        break;
      }

      case 'media': {
        if (!session || !stt) break;
        const payload = msg.media?.payload;
        if (!payload) break;
        const mulaw = Buffer.from(payload, 'base64');
        const pcm16 = muLawToPcm16(mulaw);

        // Re-assert every frame so the VAD's barge-in sensitivity can never
        // drift out of step with what the caller is actually hearing.
        vad.setAgentSpeaking(session.state === 'speaking');
        const { event } = vad.push(pcm16);
        if (event === 'start') onLocalSpeechStart();
        else if (event === 'end') onLocalSpeechEnd();

        if (!sttReady) {
          pendingAudio.push(pcm16);
          while (pendingAudio.length > 20) pendingAudio.shift();
        } else {
          stt.sendAudio(pcm16);
        }
        break;
      }

      case 'mark':
        break;

      case 'stop':
        logger.info({ callSid: session?.callSid }, 'twilio stream stop');
        cleanup();
        break;

      default:
        break;
    }
  });

  twilioWs.on('close', () => cleanup());
  twilioWs.on('error', (err) => {
    logger.error({ err: err.message }, 'twilio ws error');
    cleanup();
  });

  function cleanup() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (sttReconnectTimer) {
      clearTimeout(sttReconnectTimer);
      sttReconnectTimer = null;
    }
    stopFillerChain();
    deferredUserText = '';
    try {
      stt?.close();
    } catch {
      /* ignore */
    }
    try {
      tts?.close();
    } catch {
      /* ignore */
    }
    session?.close();
    stt = null;
    tts = null;
    sttReady = false;
    pendingAudio.length = 0;
  }

  return {
    getSession: () => session,
    cleanup,
  };
}
