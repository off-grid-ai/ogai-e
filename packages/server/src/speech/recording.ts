// A recording as speech engines take it: 16 kHz mono 16-bit WAV, and whether anyone speaks in it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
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
/** A damaged file must not keep the decoder busy for ever. */
const DECODE_WITHIN_MS = 10 * 60_000;

/** Bytes in memory or on the disk, read a piece at a time: three hours of speech is 345 MB. */
interface Bytes {
  length: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

const inMemory = (file: Uint8Array): Bytes => ({
  length: file.length,
  read: (start, end) => Promise.resolve(file.subarray(start, end))
});

async function onDisk(file: string): Promise<Bytes> {
  const { size } = await fs.promises.stat(file);
  return {
    length: size,
    read: async (start, end) => {
      const handle = await fs.promises.open(file, 'r');
      try {
        const bytes = Buffer.alloc(Math.max(0, end - start));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
        return bytes.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    }
  };
}

/** 16 kHz mono 16-bit samples, as bytes. */
export type Samples = Bytes;

/** Every writer puts the samples of a plain WAV well within this. */
const HEAD_BYTES = 4096;

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The samples of a 16 kHz mono 16-bit WAV, or undefined for any other file. */
async function speechSamples(file: Bytes): Promise<Samples | undefined> {
  const head = await file.read(0, Math.min(HEAD_BYTES, file.length));
  const view = viewOf(head);
  const tag = (at: number): string => String.fromCharCode(...head.subarray(at, at + 4));
  if (head.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let ready = false;
  // ffmpeg writes a note between the format and the samples, so the parts are walked, not counted on.
  for (let at = 12; at + 8 <= head.length;) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (tag(at) === 'fmt ' && body + 16 <= head.length)
      ready =
        view.getUint16(body, true) === 1 &&
        view.getUint16(body + 2, true) === 1 &&
        view.getUint32(body + 4, true) === RATE &&
        view.getUint16(body + 14, true) === 16;
    if (tag(at) === 'data') {
      const bytes = Math.min(size, file.length - body);
      const length = bytes - (bytes % 2);
      return ready
        ? { length, read: (start, end) => file.read(body + start, body + Math.min(end, length)) }
        : undefined;
    }
    at = body + size + (size % 2);
  }
  return undefined;
}

/** How loud these samples are, as the root mean square, of 1. */
function loudness(samples: DataView, start: number, end: number): number {
  let sum = 0;
  for (let at = start; at < end; at += 2) sum += (samples.getInt16(at, true) / 0x8000) ** 2;
  return Math.sqrt(sum / ((end - start) / 2));
}

/** Whether there is a voice in it. Stops at the first few words. */
function hasSpeech(samples: DataView): boolean {
  let loud = 0;
  for (let start = 0; start < samples.byteLength; start += FRAME * 2) {
    const end = Math.min(start + FRAME * 2, samples.byteLength);
    if (loudness(samples, start, end) >= SPEECH_LEVEL && ++loud >= SPEECH_FRAMES) return true;
  }
  return false;
}

export interface Part {
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  samples: DataView;
  /** Where the part after it starts, in bytes. */
  next: number;
}

/**
 * The part of a recording that starts at this byte, at most this long. It is cut at the quietest moment of its last 10
 * seconds, so no word is split in two. With `skipSilence`, the first part with a voice in it. Undefined when there is
 * none.
 */
export async function partFrom(
  samples: Samples,
  from: number,
  { partSeconds, skipSilence }: { partSeconds: number; skipSilence: boolean }
): Promise<Part | undefined> {
  const second = RATE * 2;
  for (let start = from; start === 0 || start < samples.length;) {
    const read = viewOf(await samples.read(start, start + partSeconds * second));
    const last = start + read.byteLength >= samples.length;
    const end = last ? read.byteLength : quietestMoment(read, read.byteLength - 10 * second);
    const part = new DataView(read.buffer, read.byteOffset, end);
    if (!skipSilence || hasSpeech(part))
      return { start: start / second, end: (start + end) / second, samples: part, next: start + end };
    if (!end) return undefined;
    start += end;
  }
  return undefined;
}

/** The middle of the quietest 100 ms from this byte on. */
function quietestMoment(samples: DataView, from: number): number {
  let quietest = Infinity;
  let found = samples.byteLength;
  for (let at = from; at + FRAME * 2 <= samples.byteLength; at += FRAME * 2) {
    const level = loudness(samples, at, at + FRAME * 2);
    if (level < quietest) [quietest, found] = [level, at + FRAME];
  }
  return found;
}

/** 16 kHz mono 16-bit samples as a WAV file. */
export function wavOf(samples: DataView): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(WAV_HEAD + samples.byteLength);
  wav.set(wavHead(samples.byteLength));
  wav.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), WAV_HEAD);
  return wav;
}

const WAV_HEAD = 44;
const COPY_BYTES = 16 * 1024 * 1024;

/** The same on the disk, a piece at a time: a long meeting is hundreds of megabytes. */
export async function writeWav(file: string, samples: Samples): Promise<void> {
  const out = await fs.promises.open(file, 'w');
  try {
    await out.writeFile(wavHead(samples.length));
    for (let at = 0; at < samples.length; at += COPY_BYTES)
      await out.writeFile(await samples.read(at, at + COPY_BYTES));
  } finally {
    await out.close();
  }
}

/** What stands before this many bytes of samples. */
function wavHead(bytes: number): Uint8Array {
  const wav = new Uint8Array(WAV_HEAD);
  const head = new DataView(wav.buffer);
  const tag = (at: number, text: string): void => wav.set(new TextEncoder().encode(text), at);
  tag(0, 'RIFF');
  head.setUint32(4, 36 + bytes, true);
  tag(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, RATE, true);
  head.setUint32(28, RATE * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  tag(36, 'data');
  head.setUint32(40, bytes, true);
  return wav;
}

/** A recording a caller sent: its bytes, or its place on this disk. */
export interface Recording {
  file: Uint8Array | string;
  extension: string;
}

/** The samples of any sound or video file. What ffmpeg writes for it goes into `dir`, which the caller owns. */
export async function samplesOf(
  { file, extension }: Recording,
  { ffmpeg, dir, signal }: { ffmpeg: string; dir: string; signal?: AbortSignal }
): Promise<Samples> {
  const plain = await speechSamples(typeof file === 'string' ? await onDisk(file) : inMemory(file));
  if (plain) return plain;
  const from = typeof file === 'string' ? file : path.join(dir, 'recording');
  if (typeof file !== 'string') await fs.promises.writeFile(from, file);
  const to = path.join(dir, 'speech.wav');
  try {
    const args = ['-nostdin', '-v', 'error', '-y', '-i', from, '-vn', '-ar', String(RATE), '-ac', '1'];
    await run(ffmpeg, [...args, '-c:a', 'pcm_s16le', '-f', 'wav', to], {
      timeout: DECODE_WITHIN_MS,
      windowsHide: true,
      signal
    });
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
    throw unreadable(said);
  }
  const samples = await speechSamples(await onDisk(to));
  if (!samples) throw unreadable();
  return samples;
}

const unreadable = (why?: string): Error =>
  Object.assign(new Error('This recording could not be read' + (why ? ': ' + why : '.')), { status: 400 });
