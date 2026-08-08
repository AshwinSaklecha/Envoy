/**
 * G.711 μ-law <-> 16-bit linear PCM codec.
 *
 * Twilio Media Streams deliver/accept 8 kHz μ-law (audio/x-mulaw). Sarvam STT
 * streaming accepts raw PCM (pcm_s16le) / WAV but NOT μ-law, so we must decode
 * inbound telephony audio to PCM16 before sending it upstream. Sarvam TTS can
 * emit μ-law/8000 directly, so no re-encode is needed on the outbound path
 * (but encodeMuLaw is provided for completeness / tests / tone generation).
 *
 * Reference: ITU-T G.711. Pure JS, zero dependencies — deterministic and
 * unit-testable without any external services.
 */

const BIAS = 0x84; // 132
const CLIP = 32635;

/** Decode a single μ-law byte (0..255) to a signed 16-bit PCM sample. */
export function muLawDecodeSample(muLawByte) {
  muLawByte = ~muLawByte & 0xff;
  const sign = muLawByte & 0x80;
  const exponent = (muLawByte >> 4) & 0x07;
  const mantissa = muLawByte & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  // `|| 0` normalizes -0 -> 0 (both μ-law zero aliases decode to a clean 0).
  return (sign ? -sample : sample) || 0;
}

/** Encode a signed 16-bit PCM sample to a single μ-law byte (0..255). */
export function muLawEncodeSample(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;

  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) {
    exponent--;
  }

  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  const muLawByte = ~(sign | (exponent << 4) | mantissa) & 0xff;
  return muLawByte;
}

/**
 * Decode a μ-law Buffer to a little-endian PCM16 Buffer.
 * @param {Buffer} muLawBuf
 * @returns {Buffer} pcm16le (2 bytes per sample)
 */
export function muLawToPcm16(muLawBuf) {
  const out = Buffer.allocUnsafe(muLawBuf.length * 2);
  for (let i = 0; i < muLawBuf.length; i++) {
    out.writeInt16LE(muLawDecodeSample(muLawBuf[i]), i * 2);
  }
  return out;
}

/**
 * Encode a little-endian PCM16 Buffer to a μ-law Buffer.
 * @param {Buffer} pcm16Buf
 * @returns {Buffer} μ-law (1 byte per sample)
 */
export function pcm16ToMuLaw(pcm16Buf) {
  const sampleCount = Math.floor(pcm16Buf.length / 2);
  const out = Buffer.allocUnsafe(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = muLawEncodeSample(pcm16Buf.readInt16LE(i * 2));
  }
  return out;
}

/**
 * Wrap a raw PCM16 (mono) buffer in a minimal WAV container. Useful because
 * Sarvam's SDK-style helpers and some encodings expect WAV framing.
 * @param {Buffer} pcm16Buf
 * @param {number} sampleRate
 */
export function pcm16ToWav(pcm16Buf, sampleRate = 8000) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcm16Buf.length;
  const header = Buffer.allocUnsafe(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcm16Buf]);
}
