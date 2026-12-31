import { EngineStepError, type EngineDevice } from '@ogai/router';
import type { Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { files } from '../files';
import { measured, type Timed } from '../measure';
import { toPcm16 } from './sound';
import {
  finished,
  say,
  SpeechModel,
  untilStopped,
  type Heard,
  type Listening,
  type LivePiece,
  type LiveSound
} from './types';
import { cleanTranscript } from './words';

declare const require: (id: string) => unknown;

/** The slice of whisper.rn this package uses. */
interface Transcript {
  result: string;
  language?: string;
  segments?: { text: string; t0: number; t1: number }[];
}
interface WhisperContext {
  transcribe(path: string, options: object): { stop: () => unknown; promise: Promise<Transcript> };
  release(): Promise<void>;
}
interface WhisperRn {
  RealtimeTranscriber: RealtimeTranscriber;
  initWhisper: (options: { filePath: string; useGpu?: boolean; useCoreMLIos?: boolean }) => Promise<WhisperContext>;
}
interface Realtime {
  start(): Promise<void>;
  stop(): Promise<void>;
  release(): Promise<void>;
}
type RealtimeTranscriber = new (
  parts: { whisperContext: WhisperContext; audioStream: Microphone },
  options: { audioSliceSec: number; transcribeOptions: object },
  callbacks: {
    onTranscribe: (event: { type: string; sliceIndex: number; data?: { result?: string } }) => void;
    onError: (message: string) => void;
  }
) => Realtime;

function whisperRn(): WhisperRn {
  try {
    const { initWhisper } = require('whisper.rn') as WhisperRn;
    const { RealtimeTranscriber } = require('whisper.rn/realtime-transcription/RealtimeTranscriber') as WhisperRn;
    return { initWhisper, RealtimeTranscriber };
  } catch {
    throw new OgaiError('The Whisper engine is not in this app yet. Rebuild the app.', 501);
  }
}

const SAMPLE_RATE = 16_000;
/** Whisper hears 30 seconds at a time. */
const SLICE_SECONDS = 30;
/** Smaller than any Whisper model. The engine closes the whole app on a file it cannot read, so a cut-off download
 *  must not reach it. */
const SMALLEST_MODEL_BYTES = 10 * 1024 * 1024;

/** Whisper's words for one request: never a translation, and a wider search where a small model needs it. */
function decoding({ language = 'auto', prompt }: Listening): object {
  const searches = language !== 'auto' && language !== 'en';
  return {
    language,
    translate: false,
    temperature: 0,
    ...(searches ? { beamSize: 5 } : {}),
    ...(prompt ? { prompt } : {})
  };
}

/** The app's microphone, as whisper.rn reads one. */
class Microphone {
  private leave: (() => void) | undefined;
  private onSound:
    ((data: { data: Uint8Array; sampleRate: number; channels: number; timestamp: number }) => void) | undefined;
  private onStatus: ((recording: boolean) => void) | undefined;
  constructor(private readonly sound: LiveSound) {}
  async initialize(): Promise<void> {}
  start(): Promise<void> {
    if (this.leave) return Promise.resolve();
    this.leave = this.sound.listen(samples =>
      this.onSound?.({ data: toPcm16(samples), sampleRate: SAMPLE_RATE, channels: 1, timestamp: Date.now() })
    );
    this.onStatus?.(true);
    return Promise.resolve();
  }
  stop(): Promise<void> {
    if (!this.leave) return Promise.resolve();
    this.leave();
    this.leave = undefined;
    this.onStatus?.(false);
    return Promise.resolve();
  }
  isRecording(): boolean {
    return !!this.leave;
  }
  onData(callback: NonNullable<Microphone['onSound']>): void {
    this.onSound = callback;
  }
  /** The app hears about its own microphone's failures. */
  onError(): void {}
  onStatusChange(callback: (recording: boolean) => void): void {
    this.onStatus = callback;
  }
  release(): Promise<void> {
    return this.stop();
  }
}

/** Words never vanish: a piece that is heard as nothing keeps its last guess. */
class LiveWords {
  private readonly pieces = new Map<number, string>();
  hear(id: number, raw: string): void {
    const text = cleanTranscript(raw).replace(/\s+/g, ' ');
    if (text || !this.pieces.has(id)) this.pieces.set(id, text);
  }
  /** whisper.rn sends a piece again as it grows, and moves on once it is full: all but the newest are settled. */
  list(): LivePiece[] {
    const ids = [...this.pieces.keys()].sort((a, b) => a - b);
    return ids.map((id, i) => ({ id, text: this.pieces.get(id) ?? '', final: i < ids.length - 1 }));
  }
  get text(): string {
    return this.list()
      .map(piece => piece.text)
      .filter(Boolean)
      .join(' ');
  }
}

class WhisperModel extends SpeechModel {
  constructor(
    private readonly context: WhisperContext,
    readonly device: EngineDevice
  ) {
    super();
  }

  transcribe(job: Listening, stopper: Stopper): Promise<Timed<Heard>> {
    return measured(false, async () =>
      typeof job.audio === 'string' ? this.read(await finished(job, stopper), job, stopper) : this.listen(job, stopper)
    );
  }

  private async read(path: string, job: Listening, stopper: Stopper): Promise<Heard> {
    const { stop, promise } = this.context.transcribe(path, decoding(job));
    let heard: Transcript;
    try {
      heard = await untilStopped(promise, stopper, () => void Promise.resolve(stop()).catch(() => {}));
    } catch (error) {
      // The engine must be out of the model before anything else uses it or frees it.
      await promise.catch(() => {});
      if (error instanceof OgaiError) throw error;
      throw new EngineStepError(`Whisper could not transcribe this: ${say(error)}`);
    }
    const language = job.language && job.language !== 'auto' ? job.language : heard.language;
    return {
      text: cleanTranscript(heard.result ?? ''),
      ...(language ? { language } : {}),
      // whisper.cpp counts in hundredths of a second.
      segments: (heard.segments ?? [])
        .map(({ t0, t1, text }) => ({ start: t0 / 100, end: t1 / 100, text: cleanTranscript(text) }))
        .filter(({ text }) => text)
    };
  }

  /**
   * Words while the person speaks, then the whole recording once more: the live pass drops the part it was still
   * working on when it stopped, so only the recording has the last words. The live words stand in when that fails.
   */
  private async listen(job: Listening, stopper: Stopper): Promise<Heard> {
    const sound = job.audio as LiveSound;
    const { RealtimeTranscriber } = whisperRn();
    const words = new LiveWords();
    const live = new RealtimeTranscriber(
      { whisperContext: this.context, audioStream: new Microphone(sound) },
      { audioSliceSec: SLICE_SECONDS, transcribeOptions: decoding(job) },
      {
        onTranscribe: ({ type, sliceIndex, data }) => {
          if (type !== 'transcribe' || !data || stopper.requested) return;
          words.hear(sliceIndex, data.result ?? '');
          job.onTranscript?.(words.list());
        },
        onError: () => {}
      }
    );
    let path: string | undefined;
    try {
      await live.start();
      path = await finished(job, stopper);
    } catch (error) {
      if (stopper.requested || !words.text) throw error;
    } finally {
      await live.stop().catch(() => {});
      await live.release().catch(() => {});
    }
    const guess: Heard = { text: words.text, segments: [] };
    if (!path) return guess;
    try {
      const heard = await this.read(path, job, stopper);
      return heard.text ? heard : guess;
    } catch (error) {
      if (stopper.requested || !guess.text) throw error;
      return guess;
    }
  }

  release(): Promise<void> {
    return this.context.release();
  }
}

const sizeOf = (path: string): Promise<number | undefined> =>
  files()
    .stat(path)
    .then(
      file => Number(file.size),
      () => undefined
    );

/** Whether a Whisper model is on the phone in full. The engine is never given one that is not. */
export const isWhisperFile = async (path: string): Promise<boolean> =>
  ((await sizeOf(path)) ?? 0) >= SMALLEST_MODEL_BYTES;

export const loadWhisper: Loader = async ({ model, plan }, index) => {
  const planned = plan.steps[index].device;
  const { initWhisper } = whisperRn();
  const bytes = await sizeOf(model.path);
  if (bytes === undefined) throw new OgaiError(`There is no Whisper model at ${model.path}.`, 404, [], 'model_missing');
  if (bytes < SMALLEST_MODEL_BYTES)
    throw new OgaiError('This Whisper model did not download in full. Download it again.', 422, [], 'model_corrupt');
  // An iPhone uses its GPU by default. The CPU has to be asked for.
  const options = planned === 'metal' ? {} : { useGpu: false, useCoreMLIos: false };
  try {
    return { engine: new WhisperModel(await initWhisper({ filePath: model.path, ...options }), planned) };
  } catch (error) {
    throw new EngineStepError(`Whisper did not load on ${planned}: ${say(error)}`);
  }
};
