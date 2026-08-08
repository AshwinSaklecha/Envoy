import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  muLawDecodeSample,
  muLawEncodeSample,
  muLawToPcm16,
  pcm16ToMuLaw,
  pcm16ToWav,
} from '../src/audio/mulaw.js';

test('mulaw: silence encodes to 0xFF and decodes near zero', () => {
  // 0 PCM -> 0xFF in μ-law (standard "digital silence" byte).
  assert.equal(muLawEncodeSample(0), 0xff);
  // Decoding 0xFF yields a small magnitude close to zero.
  assert.ok(Math.abs(muLawDecodeSample(0xff)) <= 8);
});

test('mulaw: decode matches canonical G.711 reference values', () => {
  // Locks our decoder to the ITU-T/Sun g711.c reference table.
  assert.equal(muLawDecodeSample(0xff), 0, '0xFF is +0');
  assert.equal(muLawDecodeSample(0x7f), 0, '0x7F is -0 (alias of +0)');
  assert.equal(muLawDecodeSample(0x00), -32124, '0x00 is max negative');
  assert.equal(muLawDecodeSample(0x80), 32124, '0x80 is max positive');
});

test('mulaw: encode(decode(b)) is stable for every byte except the -0 alias', () => {
  // μ-law has two representations of zero: 0xFF (+0) and 0x7F (-0). Encoding a
  // PCM 0 canonicalizes to 0xFF, so 0x7F is the sole non-stable byte. Every
  // other byte must survive a decode->encode round trip bit-exactly.
  for (let byte = 0; byte < 256; byte++) {
    const reByte = muLawEncodeSample(muLawDecodeSample(byte));
    if (byte === 0x7f) {
      assert.equal(reByte, 0xff, '0x7F (-0) canonicalizes to 0xFF (+0)');
    } else {
      assert.equal(reByte, byte, `byte ${byte} not stable through decode->encode`);
    }
  }
});

test('mulaw: sign symmetry', () => {
  // Positive and negative PCM of equal magnitude should map to bytes that
  // differ only in the sign bit (0x80).
  const pos = muLawEncodeSample(1000);
  const neg = muLawEncodeSample(-1000);
  assert.equal(pos ^ neg, 0x80);
});

test('mulaw: buffer conversions have correct lengths', () => {
  // Avoid the 0x7F (-0) alias here since it intentionally canonicalizes to 0xFF.
  const muLaw = Buffer.from([0x00, 0x2a, 0xff, 0x80, 0x40]);
  const pcm = muLawToPcm16(muLaw);
  assert.equal(pcm.length, muLaw.length * 2, 'PCM16 is 2 bytes/sample');

  const back = pcm16ToMuLaw(pcm);
  assert.equal(back.length, muLaw.length, 'μ-law is 1 byte/sample');
  assert.deepEqual(back, muLaw, 'round-trip through PCM16 is stable');
});

test('mulaw: loud sample clips instead of overflowing', () => {
  const b = muLawEncodeSample(40000); // beyond CLIP
  assert.ok(b >= 0 && b <= 255);
  const decoded = muLawDecodeSample(b);
  assert.ok(Math.abs(decoded) <= 32124, 'clipped magnitude bounded');
});

test('wav: header is well-formed for 8kHz mono PCM16', () => {
  const pcm = Buffer.alloc(160 * 2); // 20ms @ 8kHz
  const wav = pcm16ToWav(pcm, 8000);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(24), 8000, 'sample rate');
  assert.equal(wav.readUInt16LE(22), 1, 'mono');
  assert.equal(wav.readUInt16LE(34), 16, 'bits per sample');
});
