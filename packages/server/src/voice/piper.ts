// Piper voices, for the languages Kokoro does not speak. Each voice is an ONNX file of its own with its settings beside
// it (`voice.onnx.json`), and reads eSpeak NG's phonemes as numbers.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LemonadeHost } from '../lemonade-run.js';
import { runTensors, type Tensor } from '../tensors.js';
import { phonemesOf } from './espeak.js';
import { piperPhonemeIds, piperPhonemes } from './phonemes.js';
import { wavFrom } from './wav.js';

interface PiperVoice {
  recipe?: string;
  labels?: string[];
  checkpoint?: string;
  checkpoints?: Record<string, string>;
}

interface PiperSettings {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference?: { noise_scale?: number; length_scale?: number; noise_w?: number };
  phoneme_id_map: Record<string, number[]>;
  num_speakers?: number;
}

/** A voice that runs as a bare ONNX file: a Piper one, or Kokoro's own package. */
export const isOnnxVoice = ({ recipe, labels = [] }: PiperVoice): boolean =>
  recipe === 'onnxruntime' && labels.includes('tts');

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

async function settingsOf({ checkpoint, checkpoints }: PiperVoice): Promise<PiperSettings> {
  const main = checkpoints?.main ?? checkpoint ?? '';
  const file = checkpoints?.config ?? `${main}.json`;
  if (!path.isAbsolute(file)) throw refuse(400, 'Add a Piper voice by the path of its .onnx file on this disk.');
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as PiperSettings;
  } catch {
    throw refuse(400, `This Piper voice has no settings file that can be read. It belongs at ${file}.`);
  }
}

const whole = (name: string, dims: number[], ...values: number[]): Tensor => ({
  name,
  type: 'int64',
  dims,
  data: BigInt64Array.from(values, BigInt)
});

/** The words as a WAV, spoken by the voice this engine holds. */
export async function speakPiper(
  engine: LemonadeHost,
  espeak: string,
  voice: PiperVoice,
  words: string,
  speed: number,
  signal: AbortSignal
): Promise<Buffer> {
  const { audio, espeak: language, inference = {}, phoneme_id_map, num_speakers = 1 } = await settingsOf(voice);
  const phonemes = await phonemesOf(espeak, language.voice, words, piperPhonemes, signal);
  const ids = piperPhonemeIds(phonemes, phoneme_id_map);
  const { noise_scale = 0.667, length_scale = 1, noise_w = 0.8 } = inference;
  const said = await runTensors(
    engine,
    [
      whole('input', [1, ids.length], ...ids),
      whole('input_lengths', [1], ids.length),
      { name: 'scales', type: 'float32', dims: [3], data: Float32Array.of(noise_scale, length_scale / speed, noise_w) },
      ...(num_speakers > 1 ? [whole('sid', [1], 0)] : [])
    ],
    signal
  );
  const samples = (said.find(({ name }) => name === 'output') ?? said[0])?.data;
  if (!(samples instanceof Float32Array)) throw new Error('The voice returned no audio.');
  return wavFrom(samples, audio.sample_rate);
}
