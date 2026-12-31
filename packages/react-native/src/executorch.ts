import { OgaiError } from './errors';

/** ExecuTorch, for the kinds that run on it, with the reports it sends about downloads kept from it. */

declare const require: (id: string) => unknown;

/** What the library asks of a downloader. */
interface Downloader {
  fetch(
    onProgress: (progress: number) => void,
    ...sources: string[]
  ): Promise<{ paths: string[]; wasDownloaded: boolean[] }>;
  readAsString(path: string): Promise<string>;
}
interface Fetcher extends Downloader {
  listDownloadedFiles(): Promise<string[]>;
  deleteResources(...sources: string[]): Promise<void>;
}

export const nameOf = (source: string): string => source.split(/[?#]/)[0].split('/').pop() ?? source;

/** The name ExecuTorch keeps a file under: its address, with only letters, digits, dots, dashes and underscores. */
export const keptAs = (source: string): string =>
  source
    .replace(/^https?:\/\//, '')
    .split('#')[0]
    .replace(/[^a-zA-Z0-9._-]/g, '_');

/**
 * Where these files are on the phone, downloading only what is missing. The library's downloader asks the internet for
 * the size of every file, also of those that are here: a voice that is here must load without it.
 */
export async function pathsOf(
  fetcher: Fetcher,
  onProgress: (progress: number) => void,
  sources: string[]
): Promise<string[]> {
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

let ready: { engine: unknown; fetcher: Fetcher } | undefined;

/** The library, started. `Slice` is the part of it the caller uses. */
export function executorch<Slice>(): { engine: Slice; fetcher: Fetcher } {
  try {
    ready ??= start();
  } catch {
    throw new OgaiError('ExecuTorch is not in this app yet. Rebuild the app.', 501);
  }
  return ready as { engine: Slice; fetcher: Fetcher };
}

function start(): { engine: unknown; fetcher: Fetcher } {
  const engine = require('react-native-executorch/legacy') as {
    initExecutorch(config: { resourceFetcher: Downloader }): void;
  };
  const { BareResourceFetcher: fetcher } = require('react-native-executorch-bare-resource-fetcher') as {
    BareResourceFetcher: Fetcher;
  };
  engine.initExecutorch({ resourceFetcher: quiet(fetcher) });
  return { engine, fetcher };
}
