// A recording as speech engines take it: 16 kHz mono 16-bit WAV, and whether anyone speaks in it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const RATE = 16_000;
/** 100 ms. */
const FRAME = RATE / 10;
/** Quiet speech is louder than this (root mean square, of 1); the sound of a room is not. */
const SPEECH_LEVEL = 0.008;
/** Shorter than one short word, so a recording with a single "yes" in it still counts as speech. */
const SPEECH_FRAMES = 3;
/** The longest part a recording is cut into. */
const PART_SECONDS = 600;
/** A damaged file must not keep the decoder busy for ever. */
const DECODE_WITHIN_MS = 10 * 60_000;

/** The samples of a 16 kHz mono 16-bit WAV, or undefined for any other file. */
export function speechSamples(file: Uint8Array): DataView | undefined {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number): string => String.fromCharCode(...file.subarray(at, at + 4));
  if (file.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let ready = false;
  // ffmpeg writes a note between the format and the samples, so the parts are walked, not counted on.
  for (let at = 12; at + 8 <= file.length;) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (tag(at) === 'fmt ' && body + 16 <= file.length)
      ready =
        view.getUint16(body, true) === 1 &&
        view.getUint16(body + 2, true) === 1 &&
        view.getUint32(body + 4, true) === RATE &&
        view.getUint16(body + 14, true) === 16;
    if (tag(at) === 'data') {
      const bytes = Math.min(size, file.length - body);
      return ready ? new DataView(file.buffer, file.byteOffset + body, bytes - (bytes % 2)) : undefined;
    }
    at = body + size + (size % 2);
  }
  return undefined;
}

/** Whether there is a voice in it. Stops at the first few words, so a long recording costs no more than a short one. */
export function hasSpeech(samples: DataView): boolean {
  let loud = 0;
  for (let start = 0; start < samples.byteLength; start += FRAME * 2) {
    const end = Math.min(start + FRAME * 2, samples.byteLength);
    if (loudness(samples, start, end) >= SPEECH_LEVEL && ++loud >= SPEECH_FRAMES) return true;
  }
  return false;
}

/** How loud these samples are, as the root mean square, of 1. */
function loudness(samples: DataView, start: number, end: number): number {
  let sum = 0;
  for (let at = start; at < end; at += 2) sum += (samples.getInt16(at, true) / 0x8000) ** 2;
  return Math.sqrt(sum / ((end - start) / 2));
}

export interface Part {
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  samples: DataView;
}

/**
 * A long recording in parts of 10 minutes at most: an engine takes no more than 100 MB at once, about 54 minutes. Each
 * is cut at the quietest moment of its last 10 seconds, so no word is split in two.
 */
export function inParts(samples: DataView): Part[] {
  const second = RATE * 2;
  const parts: Part[] = [];
  let start = 0;
  while (start === 0 || start < samples.byteLength) {
    const longest = start + PART_SECONDS * second;
    let end = samples.byteLength;
    if (end > longest) {
      let quietest = Infinity;
      for (let at = longest - 10 * second; at < longest; at += FRAME * 2) {
        const level = loudness(samples, at, at + FRAME * 2);
        if (level < quietest) [quietest, end] = [level, at + FRAME];
      }
    }
    const part = new DataView(samples.buffer, samples.byteOffset + start, end - start);
    parts.push({ start: start / second, end: end / second, samples: part });
    if (end === 0) break;
    start = end;
  }
  return parts;
}

/** 16 kHz mono 16-bit samples as a WAV file. */
export function wavOf(samples: DataView): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(44 + samples.byteLength);
  const head = new DataView(wav.buffer);
  const tag = (at: number, text: string): void => wav.set(new TextEncoder().encode(text), at);
  tag(0, 'RIFF');
  head.setUint32(4, 36 + samples.byteLength, true);
  tag(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, RATE, true);
  head.setUint32(28, RATE * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  tag(36, 'data');
  head.setUint32(40, samples.byteLength, true);
  wav.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), 44);
  return wav;
}

/** Any sound or video file as 16 kHz mono WAV. */
export async function toSpeechWav(
  file: Uint8Array,
  extension: string,
  ffmpeg: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ogai-e-speech-'));
  const from = path.join(dir, `in.${extension.replace(/[^a-z0-9]/gi, '')}`);
  const to = path.join(dir, 'out.wav');
  try {
    await fs.promises.writeFile(from, file);
    const args = ['-nostdin', '-v', 'error', '-y', '-i', from, '-vn', '-ar', String(RATE), '-ac', '1'];
    await run(ffmpeg, [...args, '-c:a', 'pcm_s16le', '-f', 'wav', to], {
      timeout: DECODE_WITHIN_MS,
      windowsHide: true,
      signal
    });
    return await fs.promises.readFile(to);
  } catch (error) {
    if (signal?.aborted) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw Object.assign(
        new Error(
          `Reading a .${extension} recording needs ffmpeg, which is not here. Send a 16 kHz mono WAV, or install it.`
        ),
        { status: 501 }
      );
    const said = (error as { stderr?: string }).stderr?.trim().split('\n').at(-1)?.replaceAll(dir, '');
    const why = said ? `: ${said}` : '.';
    throw Object.assign(new Error(`This recording could not be read${why}`), { status: 400 });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}
