import type { SpokenAudio } from './types';

/** -1 to 1 as 16-bit samples, the way a phone stores them. */
export function toPcm16(samples: Float32Array): Uint8Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return new Uint8Array(pcm.buffer);
}

/** 16-bit samples in base64, as native hands them over. */
export function fromPcm16(base64: string): Float32Array {
  const binary = atob(base64);
  const samples = new Float32Array(binary.length >> 1);
  for (let i = 0; i < samples.length; i += 1) {
    const value = binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8);
    samples[i] = (value > 0x7fff ? value - 0x10000 : value) / 0x8000;
  }
  return samples;
}

/** Every piece in one WAV file: 16-bit, one channel. */
export function wavOf(pieces: SpokenAudio[]): Uint8Array {
  const rate = pieces[0]?.sampleRate ?? 24_000;
  const bytes = pieces.reduce((sum, { samples }) => sum + samples.length * 2, 0);
  const wav = new Uint8Array(44 + bytes);
  const head = new DataView(wav.buffer);
  const tag = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) wav[at + i] = text.charCodeAt(i);
  };
  tag(0, 'RIFF');
  head.setUint32(4, 36 + bytes, true);
  tag(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  tag(36, 'data');
  head.setUint32(40, bytes, true);
  let at = 44;
  for (const { samples } of pieces) {
    wav.set(toPcm16(samples), at);
    at += samples.length * 2;
  }
  return wav;
}
