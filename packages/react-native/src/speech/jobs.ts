import { EngineStepError, readAudioInput, readSpeechInput } from '@ogai/router';
import type { EngineRanOn } from '@ogai/router';
import type { Loaded, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { files } from '../files';
import type { Kind, RunOptions, Timings } from '../kinds';
import { ranOn } from '../ranOn';
import type { RunRequest } from '../run';
import { loadKokoro } from './kokoro';
import { loadOuteTts, loadQwenAsr } from './llamaSpeech';
import { loadPhoneSpeech } from './phoneSpeech';
import { wavOf } from './sound';
import type { LiveSound, Segment, SpokenAudio, SttInput, TtsInput } from './types';
import { loadWhisper } from './whisper';

export interface SttResult {
  type: 'stt';
  model: string;
  /** What was said, or '' when nothing was. */
  text: string;
  language?: string;
  /** The time of each part in seconds, when `timestamps` was asked for. */
  segments?: Segment[];
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface TtsResult {
  type: 'tts';
  model: string;
  /** A whole WAV file. */
  audio: Uint8Array;
  contentType: 'audio/wav';
  timings: Timings;
  ran_on: EngineRanOn;
}

const isLive = (audio: unknown): audio is LiveSound => typeof (audio as LiveSound | undefined)?.listen === 'function';
/** Base64 can start with a slash too, but never has a dot in it. */
const isPath = (audio: string): boolean =>
  audio.startsWith('file://') || (audio.startsWith('/') && audio.includes('.'));

let sent = 0;
/** A recording that came as base64, as the file an engine reads. */
async function onDisk(input: Record<string, unknown>): Promise<string> {
  const read = readAudioInput(input);
  if (!read.ok) throw new OgaiError(read.error, 400);
  const fs = files();
  sent += 1;
  const path = `${fs.CachesDirectoryPath}/ogai-recording-${Date.now()}-${sent}.${read.value.extension}`;
  await fs.writeFile(path, read.value.audio, 'base64');
  return path;
}

type Run<Result> = (loaded: Loaded) => Promise<Result>;

function sttJob({ input }: RunRequest, options: RunOptions, stopper: Stopper): Run<SttResult> {
  const asked = input as unknown as SttInput;
  const { audio, language, prompt, timestamps } = asked;
  if (!isLive(audio) && !(typeof audio === 'string' && audio))
    throw new OgaiError('Send the recording in "audio": its path, base64, or a live microphone.', 400);
  return async loaded => {
    const { engine, model } = loaded;
    if (!engine.transcribe) throw new OgaiError("This model's engine can't transcribe.", 501);
    const copy = isLive(audio) || isPath(audio) ? undefined : await onDisk(input);
    try {
      const { value, ms, processorShare } = await engine.transcribe(
        {
          audio: copy ?? audio,
          ...(language ? { language } : {}),
          ...(prompt ? { prompt } : {}),
          ...(options.onListening ? { onListening: options.onListening } : {}),
          ...(options.onTranscript ? { onTranscript: options.onTranscript } : {})
        },
        stopper
      );
      return {
        type: 'stt',
        model: model.id,
        text: value.text,
        ...(value.language ? { language: value.language } : {}),
        ...(timestamps ? { segments: value.segments } : {}),
        timings: { ms },
        ran_on: ranOn(loaded, processorShare)
      };
    } finally {
      if (copy)
        await files()
          .unlink(copy)
          .catch(() => {});
    }
  };
}

function ttsJob({ input }: RunRequest, options: RunOptions, stopper: Stopper): Run<TtsResult> {
  const asked = readSpeechInput(input);
  if (!asked.ok) throw new OgaiError(asked.error, 400);
  const { text, voice } = asked.value;
  const { speed = 1 } = input as unknown as TtsInput;
  return async loaded => {
    const { engine, model } = loaded;
    if (!engine.speak) throw new OgaiError("This model's engine can't speak.", 501);
    const pieces: SpokenAudio[] = [];
    const from = Date.now();
    let first: number | undefined;
    const speaking = engine.speak(
      {
        text,
        speed,
        ...(voice ? { voice } : {}),
        ...(options.onWorking ? { onWorking: options.onWorking } : {}),
        onAudio: audio => {
          first ??= Date.now() - from;
          pieces.push(audio);
          options.onAudio?.(audio);
        }
      },
      stopper
    );
    const { ms, processorShare } = await speaking.catch((error: unknown) => {
      // Another chip would start again from the first word, which the person has already heard.
      if (error instanceof EngineStepError && pieces.length) throw new EngineStepError(error.message, true);
      throw error;
    });
    return {
      type: 'tts',
      model: model.id,
      audio: wavOf(pieces),
      contentType: 'audio/wav',
      timings: { ms, ...(first !== undefined ? { first_audio_ms: first } : {}) },
      ran_on: ranOn(loaded, processorShare)
    };
  };
}

export const sttKind: Kind = {
  loaders: { 'whisper.cpp': loadWhisper, 'llama.cpp': loadQwenAsr, system: loadPhoneSpeech },
  job: sttJob
};
export const ttsKind: Kind = {
  loaders: { executorch: loadKokoro, 'llama.cpp': loadOuteTts, system: loadPhoneSpeech },
  job: ttsJob
};
