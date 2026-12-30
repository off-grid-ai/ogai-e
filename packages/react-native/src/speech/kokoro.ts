import { EngineStepError } from '@ogai/router';
import type { Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { measured, type Timed } from '../measure';
import { say, SpeechModel, stopped, type Speaking, type Voice } from './types';

/** Kokoro on ExecuTorch. Each voice is loaded with the language it speaks, so another voice is another load. */

declare const require: (id: string) => unknown;

/** The slice of react-native-executorch this package uses. */
interface VoiceConfig {
  model: { durationPredictorSource: unknown; synthesizerSource: unknown };
  voiceSource: unknown;
  phonemizerConfig: { lang: string; taggerSource?: unknown; lexiconSource?: unknown; neuralModelSource?: unknown };
}
interface SpeechModule {
  streamInsert(text: string): void;
  stream(options: { speed: number; stopAutomatically: boolean }): AsyncIterable<Float32Array>;
  streamStop(instant: boolean): void;
  delete(): void;
}
/** What the library asks of a downloader. */
interface Downloader {
  fetch(
    onProgress: (progress: number) => void,
    ...sources: string[]
  ): Promise<{ paths: string[]; wasDownloaded: boolean[] }>;
  readAsString(path: string): Promise<string>;
}
interface Executorch {
  initExecutorch(config: { resourceFetcher: Downloader }): void;
  models: { text_to_speech: { kokoro: Record<string, Record<string, () => VoiceConfig>> } };
  TextToSpeechModule: { fromModelName(config: VoiceConfig): Promise<SpeechModule> };
}
interface Fetcher extends Downloader {
  listDownloadedFiles(): Promise<string[]>;
  deleteResources(...sources: string[]): Promise<void>;
}

const DEFAULT_VOICE = 'af_heart';
const SAMPLE_RATE = 24_000;
/** A stream that was told to stop ends within this. One that does not is stuck, and the voice is loaded again. */
const STOP_LIMIT_MS = 2_000;

/** The name ExecuTorch keeps a file under: its address, with only letters, digits, dots, dashes and underscores. */
const keptAs = (source: string): string =>
  source
    .replace(/^https?:\/\//, '')
    .split('#')[0]
    .replace(/[^a-zA-Z0-9._-]/g, '_');

/**
 * Where these files are on the phone, downloading only what is missing. The library's downloader asks the internet for
 * the size of every file, also of those that are here: a voice that is here must load without it.
 */
async function pathsOf(fetcher: Fetcher, onProgress: (progress: number) => void, sources: string[]): Promise<string[]> {
  // There is no folder before the first download.
  const kept = await fetcher.listDownloadedFiles().catch((): string[] => []);
  const here = new Map(kept.map(path => [nameOf(path), path]));
  const missing = sources.filter(source => !here.has(keptAs(source)));
  if (missing.length > 0) {
    const { paths } = await fetcher.fetch(onProgress, ...missing);
    missing.forEach((source, index) => here.set(keptAs(source), paths[index]));
  }
  return sources.map(source => here.get(keptAs(source))!);
}

/**
 * The library tells its maker's server, and Hugging Face's counter, about each file it hears was downloaded. It has no
 * switch for that, so it never hears of one.
 */
const quiet = (fetcher: Fetcher): Downloader => ({
  fetch: async (onProgress, ...sources) => ({
    paths: await pathsOf(fetcher, onProgress, sources),
    wasDownloaded: sources.map(() => false)
  }),
  readAsString: path => fetcher.readAsString(path)
});

let ready: { executorch: Executorch; fetcher: Fetcher } | undefined;
function parts(): { executorch: Executorch; fetcher: Fetcher } {
  if (ready) return ready;
  try {
    const executorch = require('react-native-executorch/legacy') as Executorch;
    const { BareResourceFetcher } = require('react-native-executorch-bare-resource-fetcher') as {
      BareResourceFetcher: Fetcher;
    };
    executorch.initExecutorch({ resourceFetcher: quiet(BareResourceFetcher) });
    ready = { executorch, fetcher: BareResourceFetcher };
    return ready;
  } catch {
    throw new OgaiError('Kokoro’s engine is not in this app yet. Rebuild the app.', 501);
  }
}

const isText = (source: unknown): source is string => typeof source === 'string';
const nameOf = (source: string): string => source.split(/[?#]/)[0].split('/').pop() ?? source;

/** "en-us" as "en-US". */
function languageOf(code: string): string {
  const [language, region] = code.replace('_', '-').split('-');
  return region ? `${language.toLowerCase()}-${region.toUpperCase()}` : language.toLowerCase();
}

let known: Map<string, VoiceConfig> | undefined;
/** Every voice by its id ('af_heart'), which is its file's name. */
function configs(): Map<string, VoiceConfig> {
  known ??= new Map(
    Object.entries(parts().executorch.models.text_to_speech.kokoro).flatMap(([locale, voices]) =>
      Object.entries(voices).map(([name, make]): [string, VoiceConfig] => {
        const config = make();
        const file = isText(config.voiceSource) ? nameOf(config.voiceSource).replace(/\.[^.]+$/, '') : '';
        return [file || `${locale}.${name}`, config];
      })
    )
  );
  return known;
}

function configOf(voice: string): VoiceConfig {
  const config = configs().get(voice);
  if (config) return config;
  throw new OgaiError(`Kokoro has no voice called ${voice}.`, 400, [], 'voice_unknown');
}

function sourcesOf(voice: string): string[] {
  const { model, voiceSource, phonemizerConfig: words } = configOf(voice);
  return [
    model.durationPredictorSource,
    model.synthesizerSource,
    voiceSource,
    words.taggerSource,
    words.lexiconSource,
    words.neuralModelSource
  ].filter(isText);
}

/** The fetcher refuses two downloads at once, even of files they share. */
let fetching: Promise<unknown> = Promise.resolve();

/** Kokoro's voices and their files, which ExecuTorch keeps in a folder of its own. */
export const kokoro = {
  /** Every voice it can speak with. The second letter of an id is f for a woman's voice, m for a man's. */
  voices: (): Voice[] =>
    [...configs()].map(([id, { phonemizerConfig }]) => ({
      id,
      language: languageOf(phonemizerConfig.lang),
      gender: id.charAt(1) === 'f' ? 'Female' : 'Male',
      ...(id === DEFAULT_VOICE ? { isDefault: true } : {})
    })),
  /** Download what a voice needs and is not here yet. */
  download(voice: string, onProgress: (progress: number) => void = () => {}): Promise<void> {
    const sources = sourcesOf(voice);
    const work = fetching.then(async () => {
      await pathsOf(parts().fetcher, onProgress, sources);
    });
    fetching = work.catch(() => {});
    return work;
  },
  /** Whether every file of this voice is on the phone. */
  async isHere(voice: string): Promise<boolean> {
    const here = new Set((await parts().fetcher.listDownloadedFiles()).map(nameOf));
    return sourcesOf(voice).every(source => here.has(keptAs(source)));
  },
  /** Delete every voice and the model. Unload it first. */
  async remove(): Promise<void> {
    await parts().fetcher.deleteResources(...new Set([...configs().keys()].flatMap(sourcesOf)));
  }
};

/** Its files come first, so the library has nothing to download, whichever downloader the app gave it. */
async function open(voice: string): Promise<SpeechModule> {
  const config = configOf(voice);
  await kokoro.download(voice);
  return parts().executorch.TextToSpeechModule.fromModelName(config);
}

class Kokoro extends SpeechModel {
  readonly device = 'cpu';
  constructor(
    private module: SpeechModule | undefined,
    private voice: string
  ) {
    super();
  }

  speak(job: Speaking, stopper: Stopper): Promise<Timed<void>> {
    return measured(false, async () => {
      if (stopper.requested) throw stopped();
      if (job.voice && job.voice !== this.voice) await this.change(job.voice);
      if (stopper.requested) throw stopped();
      await this.stream(this.module!, job, stopper);
    });
  }

  /** The old voice goes first: two of them take 600 MB. */
  private async change(voice: string): Promise<void> {
    configOf(voice);
    this.module?.delete();
    this.module = undefined;
    try {
      this.module = await open(voice);
      this.voice = voice;
    } catch (error) {
      this.broken = true;
      throw new EngineStepError(`This voice did not load: ${say(error)}`);
    }
  }

  private async stream(module: SpeechModule, job: Speaking, stopper: Stopper): Promise<void> {
    const text = job.text.trim();
    const run = async (): Promise<void> => {
      // It speaks what it holds once a sentence ends.
      module.streamInsert('.?!;'.includes(text.slice(-1)) ? text : `${text}.`);
      for await (const samples of module.stream({ speed: 1, stopAutomatically: true }))
        if (!stopper.requested) job.onAudio({ samples, sampleRate: SAMPLE_RATE });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<void>(resolve => {
      stopper.onStop(() => {
        module.streamStop(true);
        timer = setTimeout(() => {
          this.broken = true;
          resolve();
        }, STOP_LIMIT_MS);
      });
    });
    try {
      await Promise.race([run(), stuck]);
    } catch (error) {
      if (!stopper.requested) {
        module.streamStop(true);
        throw new EngineStepError(`The voice stopped: ${say(error)}`);
      }
    } finally {
      clearTimeout(timer);
      stopper.onStop(() => {});
    }
    if (stopper.requested) throw stopped();
  }

  release(): Promise<void> {
    this.module?.delete();
    this.module = undefined;
    return Promise.resolve();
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
