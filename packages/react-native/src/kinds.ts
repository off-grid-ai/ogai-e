import type { EngineType } from '@ogai/router';
import type { ChatListeners } from './chat';
import type { FitCheck, Loaded, Loader, Stopper } from './engine';
import { labelKind, type LabelResult } from './label';
import { videoKind, type ClipListeners, type VideoResult } from './media/clips';
import { imageKind, type ImageResult } from './media/pictures';
import type { DownloadProgress, ensureModel } from './models';
import type { RunRequest } from './run';
import { sttKind, ttsKind, type SttResult, type TtsResult } from './speech/jobs';
import type { SpeechListeners } from './speech/types';
import { chatKind, embedKind, rerankKind, type ChatResult, type EmbedResult, type RerankResult } from './textKinds';

/**
 * Every kind of AI run() knows. To add one, write it in its own files and give it a line in KINDS, in ResultByType and,
 * if it reports while it works, in RunOptions. ADDING-A-KIND.md has the steps.
 */
export interface Kind {
  /** The engine for each runtime that can run this kind. */
  loaders: Readonly<Record<string, Loader>>;
  /** For an engine whose models can be too big for the phone: the check before one is loaded. */
  fits?: Readonly<Record<string, FitCheck>>;
  /** Checks the input at once, before a model loads for nothing; the job it gives back runs on the loaded model. */
  job(
    request: RunRequest,
    options: RunOptions,
    stopper: Stopper
  ): (loaded: Loaded, fresh: () => Promise<Loaded>) => Promise<RunResult>;
  /** Finds or downloads the model. Only for a kind whose models are more than a file and its projector. */
  files?: typeof ensureModel;
}

export const KINDS: Readonly<Partial<Record<EngineType, Kind>>> = {
  chat: chatKind,
  embed: embedKind,
  rerank: rerankKind,
  label: labelKind,
  stt: sttKind,
  tts: ttsKind,
  image: imageKind,
  video: videoKind
};

export interface ResultByType {
  chat: ChatResult;
  embed: EmbedResult;
  rerank: RerankResult;
  label: LabelResult;
  stt: SttResult;
  tts: TtsResult;
  image: ImageResult;
  video: VideoResult;
}

export type RunResult = ResultByType[keyof ResultByType];
export type ResultOf<T extends EngineType> = T extends keyof ResultByType ? ResultByType[T] : never;

export interface RunOptions extends Pick<ChatListeners, 'onToolCall'>, SpeechListeners, ClipListeners {
  /** Each new piece of a chat reply as it is written. */
  onToken?: (token: string) => void;
  /** Each new piece of a model's thinking, before it answers. */
  onReasoning?: (token: string) => void;
  /** Download progress, the first time a model is used. */
  onDownload?: (progress: DownloadProgress) => void;
  /** Abort it to stop. A chat resolves with what it wrote so far and `finish_reason: 'stopped'`; speech rejects with the
   *  code 'stopped'. */
  signal?: AbortSignal;
}

export interface Timings {
  /** Wall time of the run, load excluded. */
  ms: number;
  /** Until the first word of a chat reply. */
  first_token_ms?: number;
  /** Until the first sound of a voice. */
  first_audio_ms?: number;
  prompt_tokens_per_second?: number;
  tokens_per_second?: number;
}
