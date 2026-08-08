/**
 * Local energy-based VAD for Twilio telephony audio.
 *
 * Sarvam's `with_vad=true` signals proved unreliable on live calls (observed
 * 2026-08-08: transcripts arrived but START_SPEECH/END_SPEECH never did), which
 * left the agent unable to detect barge-in and forced sentence-chopping on a
 * blind timer. We compute speech activity ourselves from the PCM frames Twilio
 * already sends, so the voice loop never depends on provider VAD.
 *
 * Twilio sends 20 ms frames of 8 kHz μ-law → 160 PCM16 samples per frame.
 */

/** RMS amplitude of a PCM16 LE buffer (0..32767). */
export function frameRms(pcm16Buf) {
  const samples = Math.floor(pcm16Buf.length / 2);
  if (samples === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcm16Buf.readInt16LE(i * 2);
    sumSquares += s * s;
  }
  return Math.sqrt(sumSquares / samples);
}

/**
 * Streaming speech detector with hangover.
 *
 * Speech starts after `startFrames` consecutive loud frames (debounces clicks
 * and line noise). Speech ends only after `silenceMs` of continuous quiet, so
 * natural pauses mid-sentence do not cut the caller off.
 *
 * The noise floor adapts to the line during silence, which matters because
 * mobile/VoIP calls vary a lot in background level.
 *
 * Detection is deliberately ASYMMETRIC. While the agent is speaking
 * (`setAgentSpeaking(true)`) the start test is loosened, because the cost of a
 * false barge-in is the agent stopping a beat early, while the cost of a missed
 * one is the agent talking straight over the caller — which is what makes it
 * feel like a bad bot. End-of-utterance detection is untouched.
 *
 * @param {object} [opts]
 * @param {number} [opts.silenceMs]           quiet time that ends an utterance
 * @param {number} [opts.startFrames]         loud frames needed to start speech
 * @param {number} [opts.bargeInStartFrames]  loud frames needed to interrupt
 * @param {number} [opts.minRms]              absolute floor; below this is silence
 * @param {number} [opts.marginRatio]         speech must exceed noiseFloor * ratio
 * @param {number} [opts.bargeInMarginRatio]  looser ratio while the agent talks
 * @param {number} [opts.frameMs]             duration of one incoming frame
 */
export function createVad({
  silenceMs = 700,
  startFrames = 3,
  /**
   * 2 frames = 40ms. Short enough that "stop" / "no" / "wait" registers before
   * the agent gets another word out; not 1, so a lone echo transient or line
   * click cannot cut the agent off on its own.
   */
  bargeInStartFrames = 2,
  minRms = 300,
  marginRatio = 2.2,
  /**
   * Interrupting speech only needs to clear the noise floor by 1.5x instead of
   * 2.2x. Barge-in happens over the agent's own TTS echo, which is the worst
   * possible moment to demand a lot of headroom.
   */
  bargeInMarginRatio = 1.5,
  frameMs = 20,
} = {}) {
  let speaking = false;
  let loudRun = 0;
  let quietMs = 0;
  // Start pessimistic; adapts down on a quiet line, up on a noisy one.
  let noiseFloor = minRms;
  /** Set by the media handler while the agent's TTS is playing to the caller. */
  let agentSpeaking = false;
  /** Turned off when the caller's line echoes badly — see media-stream.js. */
  let bargeInSensitivity = true;

  /** True when the loosened start test should apply to this frame. */
  const hairTrigger = () => agentSpeaking && bargeInSensitivity;

  return {
    get speaking() {
      return speaking;
    },
    get noiseFloor() {
      return noiseFloor;
    },
    get agentSpeaking() {
      return agentSpeaking;
    },

    /**
     * Tell the VAD whether the agent is currently speaking. Drives both the
     * loosened start test and the noise-floor freeze below.
     */
    setAgentSpeaking(value) {
      agentSpeaking = Boolean(value);
    },

    /**
     * Disable the loosened start test for the rest of the call. Escape hatch
     * for lines where the agent's own audio comes back loud enough to trip it.
     */
    setBargeInSensitivity(value) {
      bargeInSensitivity = Boolean(value);
    },

    /**
     * Feed one PCM16 frame.
     * @param {Buffer} pcm16Buf
     * @returns {{event: 'start'|'end'|null, rms: number, speaking: boolean}}
     */
    push(pcm16Buf) {
      const rms = frameRms(pcm16Buf);
      const hot = hairTrigger();
      const threshold = Math.max(minRms, noiseFloor * (hot ? bargeInMarginRatio : marginRatio));
      const isLoud = rms > threshold;

      // Track the line's ambient level only while the caller is quiet AND the
      // agent is not talking. The agent's TTS echoes back on the inbound line;
      // letting that echo raise the floor makes the caller undetectable at
      // exactly the moment they are trying to interrupt.
      if (!isLoud && !agentSpeaking) {
        noiseFloor = noiseFloor * 0.95 + rms * 0.05;
      }

      let event = null;

      if (isLoud) {
        quietMs = 0;
        loudRun += 1;
        if (!speaking && loudRun >= (hot ? bargeInStartFrames : startFrames)) {
          speaking = true;
          event = 'start';
        }
      } else {
        loudRun = 0;
        if (speaking) {
          quietMs += frameMs;
          if (quietMs >= silenceMs) {
            speaking = false;
            quietMs = 0;
            event = 'end';
          }
        }
      }

      return { event, rms, speaking };
    },

    /** Force-reset between turns / reconnects. */
    reset() {
      speaking = false;
      loudRun = 0;
      quietMs = 0;
      agentSpeaking = false;
      bargeInSensitivity = true;
    },
  };
}
