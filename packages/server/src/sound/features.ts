// What a sound is like, as numbers: openWakeWord's speech features, which a small classifier can tell a word by.
import type { EngineRanOn } from '@ogai/router';
import type http from 'node:http';
import path from 'node:path';
import { refuse } from '../onnx-route.js';
import { recordingIn } from '../speech/transcribe.js';
import { samplesOf } from '../speech/recording.js';
import { workFolder } from '../speech/upload.js';

/** Ships with this package: 96 numbers for each 80 ms of speech. */
export const SOUND_MODEL = 'openwakeword';
export const SOUND_MODEL_FOLDER = path.join('models', SOUND_MODEL);
export const SOUND_MODEL_FILE = 'embedding_model.onnx';
/** Marks a model that takes sound and not words. */
export const SOUND_LABEL = 'sound';

/** An hour of 16 kHz speech, far more than anyone tells a word from. */
const MOST_BYTES = 3600 * 16_000 * 2;

export interface Sound {
  samples: Uint8Array;
  /** The route that takes them. */
  route: string;
}

/** The sound in a request, as the engine takes it. */
export async function soundIn(
  input: Record<string, unknown>,
  { ffmpeg = 'ffmpeg', res, signal }: { ffmpeg?: string; res: http.ServerResponse; signal: AbortSignal }
): Promise<Sound> {
  const { stream } = input;
  if (stream !== undefined && (typeof stream !== 'string' || !stream || stream.length > 200))
    throw refuse(400, '"stream" is a name of up to 200 characters.');
  const samples = await samplesOf(recordingIn(input), { ffmpeg, dir: await workFolder(res), signal });
  if (!samples.length) throw refuse(400, 'The recording is empty.');
  if (samples.length > MOST_BYTES) throw refuse(413, 'Send at most an hour of sound at a time.');
  return {
    samples: await samples.read(0, samples.length),
    route: stream ? `/hear?stream=${encodeURIComponent(stream)}` : '/hear'
  };
}

export const soundAnswer =
  (model: string) =>
  ({ embeddings }: { embeddings: number[][] }, ranOn: EngineRanOn): object => ({
    object: 'list',
    model,
    data: embeddings.map((embedding, index) => ({ object: 'embedding', index, embedding })),
    ran_on: ranOn
  });
