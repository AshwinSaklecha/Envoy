/**
 * Maya Research does NOT provide a Speech-to-Text API.
 * Maya is TTS-only. STT always uses Sarvam (saaras:v3).
 *
 * This file is kept as a stub so existing imports don't break.
 * The server.js createStt factory has been updated to never call this.
 */
export function createMayaStt() {
  throw new Error(
    'Maya Research does not provide STT. Use Sarvam (createSarvamStt) for speech-to-text.'
  );
}
