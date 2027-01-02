import { OgaiError } from './errors';
import { files } from './files';
import { downloadTo } from './models';

/** ExecuTorch, for the kinds that run on it, and the files it runs, which this package downloads itself. */

declare const require: (id: string) => unknown;

export const nameOf = (source: string): string => source.split(/[?#]/)[0].split('/').pop() ?? source;

/** The name a file is kept under: its address, with only letters, digits, dots, dashes and underscores. */
const keptAs = (source: string): string =>
  source
    .replace(/^https?:\/\//, '')
    .split('#')[0]
    .replace(/[^a-zA-Z0-9._-]/g, '_');

const folder = (): string => `${files().DocumentDirectoryPath}/react-native-executorch`;
const pathOf = (source: string): string => `${folder()}/${keptAs(source)}`;

async function missingOf(sources: string[]): Promise<string[]> {
  const here = await Promise.all(sources.map(source => files().exists(pathOf(source))));
  return sources.filter((_, index) => !here[index]);
}

export const areHere = async (sources: string[]): Promise<boolean> => (await missingOf(sources)).length === 0;

/** How large a file is, so progress counts bytes and not files. 0 when its server does not say. */
const sizeOf = async (source: string): Promise<number> => {
  try {
    return Number((await fetch(source, { method: 'HEAD' })).headers.get('content-length')) || 0;
  } catch {
    return 0;
  }
};

/**
 * Where these files are on the phone, downloading only what is missing. The library has a downloader too, but it tells
 * Hugging Face's counter, and its maker's server, about each file. Nobody hears of these, and a voice that is here
 * loads without the internet.
 */
export async function pathsOf(onProgress: (progress: number) => void, sources: string[]): Promise<string[]> {
  const missing = await missingOf(sources);
  if (missing.length > 0) {
    await files().mkdir(folder());
    const sizes = await Promise.all(missing.map(sizeOf));
    const weights = sizes.every(Boolean) ? sizes : sizes.map(() => 1);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let done = 0;
    for (const [index, source] of missing.entries()) {
      await downloadTo(pathOf(source), { url: source, name: nameOf(source) }, ({ bytesWritten, contentLength }) => {
        if (contentLength > 0) onProgress((done + (weights[index] * bytesWritten) / contentLength) / total);
      });
      done += weights[index];
      onProgress(done / total);
    }
  }
  return sources.map(pathOf);
}

/** Delete the files that came from these addresses, or from anywhere under them. */
export async function forget(addresses: string[]): Promise<void> {
  const starts = addresses.map(keptAs);
  // There is no folder before the first download.
  const kept = await files()
    .readDir(folder())
    .catch(() => []);
  for (const { name, path } of kept) if (starts.some(start => name.startsWith(start))) await files().unlink(path);
}

let library: unknown;

const missing = (): OgaiError =>
  new OgaiError(
    'ExecuTorch is not in this app yet. Install react-native-executorch, react-native-worklets and ' +
      'react-native-blob-util, and rebuild the app.',
    501
  );

// Each require stands in a try block of its own: that is how Metro knows an app may do without the package. Anywhere
// else, an app without it does not build.

/** The library. `Slice` is the part of it the caller uses. */
export function executorch<Slice>(): Slice {
  try {
    library ??= require('react-native-executorch');
    return library as Slice;
  } catch {
    throw missing();
  }
}

/** A thread for a model of its own. Without one, all of ExecuTorch's work waits in one line. */
export type Thread = object;
interface Worklets {
  createWorkletRuntime(config: { name: string }): Thread;
}
export function newThread(name: string): Thread {
  let worklets: Worklets;
  try {
    worklets = require('react-native-worklets') as Worklets;
  } catch {
    throw missing();
  }
  return worklets.createWorkletRuntime({ name });
}
