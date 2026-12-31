import type { About, EngineModel, Stopper } from '../engine';
import { OgaiError } from '../errors';
import type { EngineDevice } from '@ogai/router';

/** Sound that is still being made: a microphone your app holds open. */
export interface LiveSound {
  /** Hand over each new piece as it arrives: 16 kHz, one channel, -1 to 1. Returns how to stop listening. */
  listen(onSamples: (samples: Float32Array) => void): () => void;
  /** The whole recording's path (a 16 kHz WAV), once the person has finished. */
  recording: Promise<string>;
}

/** The input of `run({ type: 'stt' })`, as OGAI-E's server takes it, plus what only a phone has. */
export interface SttInput {
  /** The recording: a path on this phone, base64, a data:audio/... address, or a microphone still open. */
  audio: string | LiveSound;
  /** The name of a base64 recording, so its format is known: "memo.wav". */
  filename?: string;
  /** The language spoken, as a two-letter code. Left out or 'auto', the model works it out. */
  language?: string;
  /** Names and unusual words that may come up, so they are spelled your way. Whisper only. */
  prompt?: string;
  /** Also give the time of each part, in `segments`. An engine that has no times gives none. */
  timestamps?: boolean;
}

/** The input of `run({ type: 'tts' })`. */
export interface TtsInput {
  /** The words to speak. */
  input: string;
  /** One of the ids from `voices()`. */
  voice?: string;
  /** 1 is normal. Only the phone's own voice changes its pace; for the others, change how fast you play the sound. */
  speed?: number;
  response_format?: 'wav';
}

export interface Segment {
  start: number;
  end: number;
  text: string;
}

/** One piece of a live recording and what was heard in it. Its words may still change until it is `final`. */
export interface LivePiece {
  id: number;
  text: string;
  final: boolean;
}

/** A piece of speech, ready to play. One channel, -1 to 1. */
export interface SpokenAudio {
  samples: Float32Array;
  sampleRate: number;
}

export interface Voice {
  id: string;
  /** Android's own voices have none. */
  name?: string;
  /** "en-US" */
  language: string;
  /** The language in the person's own words, for the phone's own voices. */
  languageLabel?: string;
  gender?: string;
  /** The one the person chose in the phone's settings. */
  isDefault?: boolean;
}

/** What a run with speech in it can tell the app while it works. */
export interface SpeechListeners {
  /** stt with a microphone: the model is loaded and listens. Now is the moment to tell the person to speak. */
  onListening?: () => void;
  /** stt with a microphone: everything heard so far, in order. Whisper only. */
  onTranscript?: (pieces: LivePiece[]) => void;
  /** tts: each piece of sound as soon as it is made, so speech can start with the first sentence. */
  onAudio?: (audio: SpokenAudio) => void;
  /** tts: the voice is still being made, for a model that takes a while before its first sound. */
  onWorking?: () => void;
}

export interface Listening
  extends Pick<SttInput, 'audio' | 'language' | 'prompt'>, Pick<SpeechListeners, 'onListening' | 'onTranscript'> {}
export interface Heard {
  text: string;
  language?: string;
  segments: Segment[];
}
export interface Speaking extends Pick<SpeechListeners, 'onWorking'> {
  text: string;
  voice?: string;
  speed: number;
  onAudio: (audio: SpokenAudio) => void;
}

/** What every speech engine shares. */
export abstract class SpeechModel implements EngineModel {
  broken = false;
  abstract readonly device: EngineDevice;
  about(): About {
    return { engine_devices: [this.device], tools: false };
  }
  abstract release(): Promise<void>;
}

export const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const stopped = (): OgaiError => new OgaiError('Stopped.', 499, [], 'stopped');

/** `work`, or a refusal as soon as the caller stops it. `act` tells the engine. */
export async function untilStopped<T>(work: Promise<T>, stopper: Stopper, act: () => void = () => {}): Promise<T> {
  const halt = new Promise<never>((_, reject) => {
    const stop = (): void => {
      act();
      reject(stopped());
    };
    stopper.onStop(stop);
    if (stopper.requested) stop();
  });
  work.catch(() => {});
  try {
    return await Promise.race([work, halt]);
  } finally {
    stopper.onStop(() => {});
  }
}

const plainPath = (path: string): string => path.replace(/^file:\/\//, '');

/** The recording to read. An engine that cannot listen live waits for the person to finish. */
export async function finished({ audio, onListening }: Listening, stopper: Stopper): Promise<string> {
  if (typeof audio === 'string') return plainPath(audio);
  onListening?.();
  return plainPath(await untilStopped(audio.recording, stopper));
}
