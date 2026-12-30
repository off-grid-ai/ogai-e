// Kokoro as the ONNX package Hugging Face has (`onnx-community/Kokoro-82M-v1.0-ONNX`): the weights in `onnx/`, with the
// symbols they read in `tokenizer.json` above them. Its voices are files of their own and come with OGAI-E.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LemonadeHost } from '../lemonade-run.js';
import { runTensors } from '../tensors.js';
import { englishPhonemes } from './english.js';
import { phonemesOf } from './espeak.js';
import { kokoroPhonemes } from './phonemes.js';
import { wavFrom } from './wav.js';

const SAMPLE_RATE = 24_000;
/** The most symbols it reads at once, and the size of the style it takes for each length of text. */
const MOST_SYMBOLS = 510;
const STYLE_SIZE = 256;
// Written as a path: a bundler reads `new URL(..., import.meta.url)` as files to pack.
const VOICES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'voices');
/** What the model expects around every text, and nowhere in it. */
const EDGE = 0;

/** The symbol table of the package this weights file belongs to, or undefined when it is not Kokoro's. */
export async function kokoroSymbols(weights: string): Promise<Record<string, number> | undefined> {
  const folder = path.dirname(weights);
  for (const home of [path.dirname(folder), folder]) {
    try {
      const read = async (name: string): Promise<unknown> =>
        JSON.parse(await fs.readFile(path.join(home, name), 'utf8'));
      const { model_type } = (await read('config.json')) as { model_type?: string };
      if (model_type !== 'style_text_to_speech_2') continue;
      return ((await read('tokenizer.json')) as { model: { vocab: Record<string, number> } }).model.vocab;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

/** The style a voice speaks a text of this many symbols in. */
async function styleOf(voice: string, symbols: number): Promise<Float32Array<ArrayBuffer>> {
  const bytes = await fs.readFile(path.join(VOICES, `${voice}.bin`)).catch(() => undefined);
  if (!bytes) throw Object.assign(new Error(`Kokoro has no voice called ${voice} here.`), { status: 400 });
  const at = Math.min(Math.max(symbols, 0), MOST_SYMBOLS - 1) * STYLE_SIZE * 4;
  return Float32Array.from({ length: STYLE_SIZE }, (_, i) => bytes.readFloatLE(at + i * 4));
}

export interface KokoroWords {
  espeak: string;
  voice: string;
  /** The eSpeak voice for this language, or undefined for English. */
  language: string | undefined;
  words: string;
  speed: number;
}

/** The words as a WAV, spoken by the Kokoro this engine holds. */
export async function speakKokoro(
  engine: LemonadeHost,
  symbols: Record<string, number>,
  { espeak, voice, language, words, speed }: KokoroWords,
  signal: AbortSignal
): Promise<Buffer> {
  const phonemes = language
    ? await phonemesOf(espeak, language, words, kokoroPhonemes, signal)
    : await englishPhonemes(espeak, voice.startsWith('a') ? 'en-us' : 'en', words, signal);
  const read = [...phonemes].flatMap(symbol => symbols[symbol] || []);
  const ids = [EDGE, ...read.slice(0, MOST_SYMBOLS), EDGE];
  const said = await runTensors(
    engine,
    [
      { name: 'input_ids', type: 'int64', dims: [1, ids.length], data: BigInt64Array.from(ids, BigInt) },
      { name: 'style', type: 'float32', dims: [1, STYLE_SIZE], data: await styleOf(voice, ids.length - 2) },
      { name: 'speed', type: 'float32', dims: [1], data: Float32Array.of(speed) }
    ],
    signal
  );
  const samples = (said.find(({ name }) => name === 'waveform') ?? said[0])?.data;
  if (!(samples instanceof Float32Array)) throw new Error('The voice returned no audio.');
  return wavFrom(samples, SAMPLE_RATE);
}
