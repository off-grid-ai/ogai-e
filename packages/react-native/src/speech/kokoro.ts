import { EngineStepError } from '@ogai/router';
import type { Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { areHere, executorch, forget, newThread, pathsOf, type Thread } from '../executorch';
import { measured, type Timed } from '../measure';
import { say, SpeechModel, stopped, untilStopped, type Speaking, type SpokenAudio, type Voice } from './types';

/** Kokoro on ExecuTorch. Each voice is loaded with the language it speaks, so another voice is another load. */

/** The slice of react-native-executorch this file uses. Kokoro's models are each one file, by its address or path. */
export interface KokoroModel {
  readonly name: 'kokoro';
  readonly modelPaths: { readonly durationPredictor: string | object; readonly synthesizer: string | object };
  readonly phonemizer: {
    readonly lang: string;
    readonly taggerSource?: string;
    readonly lexiconSource?: string;
    readonly neuralModelSource?: string;
  };
  /** Each voice's file, by its id. */
  readonly voices: Readonly<Record<string, string>>;
}
interface Synthesizer {
  synthesize(
    text: string,
    options: { voice: string }
  ): AsyncIterable<{ audio: SpokenAudio['samples']; sampleRate: number }>;
  synthesizeStop(): void;
  dispose(): void;
}
export interface Voices {
  models: { textToSpeech: { KOKORO: Readonly<Record<string, { readonly XNNPACK_FP32: KokoroModel }>> } };
  createKokoroTextToSpeech(model: KokoroModel, thread?: Thread): Promise<Synthesizer>;
}

const DEFAULT_VOICE = 'af_heart';
/** How long a stopped voice may take over the piece it is making. After that it counts as stuck. */
const LAST_PIECE_MS = 5000;
/** Where the voices of react-native-executorch before 1.0 came from. It can't read them any more. */
const OLD_VOICES = 'https://huggingface.co/software-mansion/react-native-executorch-kokoro/';

let known: Map<string, KokoroModel> | undefined;
/** Every voice by its id ('af_heart'), each with the model and the words of its language. */
function configs(): Map<string, KokoroModel> {
  known ??= new Map(
    Object.values(executorch<Voices>().models.textToSpeech.KOKORO).flatMap(({ XNNPACK_FP32: model }) =>
      Object.entries(model.voices).map(([id, file]): [string, KokoroModel] => [
        id,
        { ...model, voices: { [id]: file } }
      ])
    )
  );
  return known;
}

function configOf(voice: string): KokoroModel {
  const config = configs().get(voice);
  if (config) return config;
  throw new OgaiError(`Kokoro has no voice called ${voice}.`, 400, [], 'voice_unknown');
}

/** The voice with each of its files changed by `to`. */
const withFiles = (
  { name, modelPaths, phonemizer, voices }: KokoroModel,
  to: (file: string) => string
): KokoroModel => {
  const { lang, ...words } = phonemizer;
  const each = <T extends object>(group: T): T =>
    Object.fromEntries(Object.entries(group).map(([key, file]) => [key, to(file as string)])) as T;
  return { name, modelPaths: each(modelPaths), phonemizer: { lang, ...each(words) }, voices: each(voices) };
};

function sourcesOf(voice: string): string[] {
  const sources: string[] = [];
  withFiles(configOf(voice), file => (sources.push(file), file));
  return sources;
}

/** One download at a time: two voices share most of their files. */
let fetching: Promise<unknown> = Promise.resolve();

/** The voice with its files on this phone, downloading what is not here yet. */
function fetched(voice: string, onProgress: (progress: number) => void = () => {}): Promise<KokoroModel> {
  const sources = sourcesOf(voice);
  const work = fetching.then(async () => {
    if (!(await areHere(sources))) await forget([OLD_VOICES]);
    const paths = await pathsOf(onProgress, sources);
    return withFiles(configOf(voice), file => paths[sources.indexOf(file)]);
  });
  fetching = work.catch(() => {});
  return work;
}

/** "en-us" as "en-US". */
function languageOf(code: string): string {
  const [language, region] = code.replace('_', '-').split('-');
  return region ? `${language.toLowerCase()}-${region.toUpperCase()}` : language.toLowerCase();
}

/** Kokoro's voices and their files, which are kept in a folder of their own. */
export const kokoro = {
  /** Every voice it can speak with. The second letter of an id is f for a woman's voice, m for a man's. */
  voices: (): Voice[] =>
    [...configs()].map(([id, { phonemizer }]) => ({
      id,
      language: languageOf(phonemizer.lang),
      gender: id.charAt(1) === 'f' ? 'Female' : 'Male',
      ...(id === DEFAULT_VOICE ? { isDefault: true } : {})
    })),
  /** Download what a voice needs and is not here yet. */
  async download(voice: string, onProgress?: (progress: number) => void): Promise<void> {
    await fetched(voice, onProgress);
  },
  /** Whether every file of this voice is on the phone. */
  isHere: async (voice: string): Promise<boolean> => areHere(sourcesOf(voice)),
  /** Delete every voice and the model. Unload it first. */
  remove: async (): Promise<void> => forget([OLD_VOICES, ...new Set([...configs().keys()].flatMap(sourcesOf))])
};

/** Where the voices load and speak. A stuck voice blocks it for good, so the next voice then gets a new one. */
let thread: Thread | undefined;

async function open(voice: string): Promise<Synthesizer> {
  const model = await fetched(voice);
  thread ??= newThread('OgaiVoice');
  return executorch<Voices>().createKokoroTextToSpeech(model, thread);
}

class Kokoro extends SpeechModel {
  readonly device = 'cpu';
  constructor(
    private module: Synthesizer | undefined,
    private voice: string
  ) {
    super();
  }
  /** Settles when the last piece is made. A stuck voice never gets there. */
  private working: Promise<unknown> = Promise.resolve();
  /** Settles when a stopped piece is done, or counts as stuck. */
  private rest: Promise<void> = Promise.resolve();

  speak(job: Speaking, stopper: Stopper): Promise<Timed<void>> {
    return measured(false, async () => {
      if (stopper.requested) throw stopped();
      // It makes one piece at a time: behind a stuck one, this would wait for ever.
      await untilStopped(this.rest, stopper);
      if (this.broken || (job.voice && job.voice !== this.voice)) await this.change(job.voice ?? this.voice);
      if (stopper.requested) throw stopped();
      await this.stream(this.module!, job, stopper);
    });
  }

  /** The old voice goes first: two of them take 600 MB. */
  private async change(voice: string): Promise<void> {
    configOf(voice);
    await this.release();
    try {
      this.module = await open(voice);
      this.voice = voice;
      this.broken = false;
    } catch (error) {
      this.broken = true;
      throw new EngineStepError(`This voice did not load: ${say(error)}`);
    }
  }

  private async stream(module: Synthesizer, job: Speaking, stopper: Stopper): Promise<void> {
    const text = job.text.trim();
    const run = async (): Promise<void> => {
      // Without a sentence end the last word can be cut short.
      const sentence = '.?!;'.includes(text.slice(-1)) ? text : `${text}.`;
      for await (const { audio, sampleRate } of module.synthesize(sentence, { voice: this.voice }))
        if (!stopper.requested) job.onAudio({ samples: audio, sampleRate });
    };
    const work = run();
    this.working = Promise.allSettled([work]);
    try {
      // The piece it is making when it is stopped is still finished, for nobody.
      await untilStopped(work, stopper, () => {
        module.synthesizeStop();
        this.rest = this.lastPiece();
      });
    } catch (error) {
      if (!stopper.requested) throw new EngineStepError(`The voice stopped: ${say(error)}`);
    }
    if (stopper.requested) throw stopped();
  }

  /** Wait for the piece it is making. When that takes too long the voice is stuck, and its thread with it. */
  private async lastPiece(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        this.broken = true;
        thread = undefined;
        resolve();
      }, LAST_PIECE_MS);
    });
    await Promise.race([this.working, stuck]);
    clearTimeout(timer);
  }

  /** Freeing it while it makes a piece would hold up the whole app until that piece is done. */
  async release(): Promise<void> {
    const { module, working } = this;
    this.module = undefined;
    this.working = Promise.resolve();
    await this.rest;
    this.rest = Promise.resolve();
    const freed = working.then(() => module?.dispose());
    // Nobody waits for a stuck voice. If it does come back, its memory goes then.
    if (!this.broken) await freed;
  }
}

export const loadKokoro: Loader = async ({ settings }) => {
  const voice = settings.voice ?? DEFAULT_VOICE;
  try {
    return { engine: new Kokoro(await open(voice), voice) };
  } catch (error) {
    if (error instanceof OgaiError) throw error;
    throw new EngineStepError(`Kokoro did not load: ${say(error)}`);
  }
};
