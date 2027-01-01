// The one downloader of this package: engine packs, NVIDIA engines, store engines, Kev's Python. It fetches one file
// into `part` and carries on from what is already there. Checking the bytes is the caller's next step.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  HttpFailure,
  isTransientDownloadError,
  StalledDownload,
  waitUnlessAborted,
  type DownloadRetry
} from './download-retry.js';

export interface Fetching {
  signal?: AbortSignal;
  /** With nothing received for this long, the connection is given up. Left out, it waits as long as the system does. */
  stallMs?: number;
  /** Waits out a network or server failure and carries on. Left out, the first failure ends the download. */
  retry?: DownloadRetry;
  /** How many bytes of the file are on disk, as they arrive. */
  onBytes?: (onDisk: number) => void;
  /** Why nothing is arriving while it waits to try again; undefined once bytes come. */
  onWaiting?: (why: string | undefined) => void;
  fetch?: typeof fetch;
}

/** More bytes came than the file has. */
export class TooManyBytes extends Error {
  constructor() {
    super('The download is larger than expected.');
  }
}

/** Times a resume is asked again when the server sends the whole file instead of the rest. */
const RANGE_RETRIES = 3;

/** What an answer holds: the rest of the file, the whole file again, a fresh start, or something else. */
function answerTo(have: number, response: Response, bytes: number): 'resumed' | 'whole' | 'fresh' | 'invalid' {
  if (have === 0) return 'fresh';
  if (response.status === 206) {
    const range = response.headers.get('content-range');
    return range === null || range.startsWith(`bytes ${have}-`) ? 'resumed' : 'invalid';
  }
  const length = response.headers.get('content-length');
  return length === null || Number(length) === bytes ? 'whole' : 'invalid';
}

/**
 * Write one answer to `part`, dropping its first `skip` bytes (already on disk). Whatever arrived stays on disk when it
 * fails, so the next attempt carries on from it.
 */
async function receive(
  response: Response,
  part: string,
  { append, skip }: { append: boolean; skip: number },
  onChunk: (bytes: number) => void
): Promise<void> {
  const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
  // A write that fails (a full disk) fails this download; without a listener it would end the program.
  const writeFailed = new Promise<never>((_resolve, reject) => out.once('error', reject));
  writeFailed.catch(() => {});
  const closed = (): Promise<void> =>
    Promise.race([
      writeFailed,
      new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())))
    ]);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let toSkip = skip;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(Math.min(toSkip, value.byteLength));
      toSkip -= value.byteLength - chunk.byteLength;
      if (chunk.byteLength && !out.write(chunk))
        await Promise.race([new Promise<void>(resolve => out.once('drain', () => resolve())), writeFailed]);
      onChunk(chunk.byteLength);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    await closed().catch(() => {});
    throw error;
  }
  await closed();
}

/** Ends a request that receives nothing for `ms`. `heard` is called whenever something came. */
function stallWatch(ms: number | undefined, signal: AbortSignal | undefined) {
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const heard = (): void => {
    clearTimeout(timer);
    if (ms !== undefined) timer = setTimeout(() => stalled.abort(new StalledDownload()), ms);
  };
  return {
    signal: signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal,
    heard,
    stop: () => clearTimeout(timer),
    /** The stall itself when that ended the request, whatever the request made of it. */
    cause: (error: unknown): unknown => (stalled.signal.aborted && !signal?.aborted ? stalled.signal.reason : error)
  };
}

/** What one download remembers from one request to the next. */
interface Asked {
  startedOver: boolean;
  wholeAnswers: number;
}

/** One request for the rest of the file. False when it has to be asked again. */
async function ask(
  { url, bytes, part, options }: { url: string; bytes: number; part: string; options: Fetching },
  have: number,
  asked: Asked,
  watch: ReturnType<typeof stallWatch>,
  onDisk: (bytes: number) => void
): Promise<boolean> {
  watch.heard();
  const response = await (options.fetch ?? fetch)(url, {
    signal: watch.signal,
    headers: have > 0 ? { range: `bytes=${have}-` } : undefined
  });
  // 416: the server has nothing past what is on disk. Start over once.
  if (response.status === 416) {
    await response.body?.cancel();
    if (asked.startedOver) throw new Error('The download could not be resumed. Try again.');
    asked.startedOver = true;
    fs.rmSync(part, { force: true });
    return false;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new HttpFailure(response.status, url);
  }
  const answer = answerTo(have, response, bytes);
  if (answer === 'invalid') {
    await response.body.cancel();
    throw new Error('The server returned an invalid resume range.');
  }
  if (answer === 'whole' && ++asked.wholeAnswers <= RANGE_RETRIES) {
    await response.body.cancel();
    return false;
  }
  options.onWaiting?.(undefined);
  let size = have;
  await receive(response, part, { append: have > 0, skip: answer === 'whole' ? have : 0 }, count => {
    watch.heard();
    size += count;
    if (size > bytes) throw new TooManyBytes();
    if (count) onDisk(size);
  });
  return true;
}

/** Waits until it is time to try again after `thrown`, or throws it when the download is over. */
async function waitItOut(thrown: unknown, moved: boolean, { signal, retry, onWaiting }: Fetching): Promise<void> {
  const passes = thrown instanceof StalledDownload || isTransientDownloadError(thrown);
  if (signal?.aborted || !retry || !passes) throw thrown;
  if (moved) retry.progressed();
  const wait = retry.next(thrown);
  if (!wait) throw thrown;
  onWaiting?.(wait.waiting);
  await waitUnlessAborted(wait.delayMs, signal);
}

/**
 * Download the rest of a file of `bytes` bytes. A complete `part` is left as it is, and bytes on disk are never thrown
 * away by a resume: a CDN cache miss can answer a Range request with the whole file (200), so that request is asked
 * again, and if the server keeps doing it, the part on disk is read past instead of overwritten.
 */
export async function fetchFile(url: string, bytes: number, part: string, options: Fetching = {}): Promise<void> {
  const asked: Asked = { startedOver: false, wholeAnswers: 0 };
  for (;;) {
    let have = fs.statSync(part, { throwIfNoEntry: false })?.size ?? 0;
    if (have > bytes) {
      fs.rmSync(part, { force: true });
      have = 0;
    }
    options.onBytes?.(have);
    if (have === bytes && fs.existsSync(part)) return;
    let moved = false;
    const watch = stallWatch(options.stallMs, options.signal);
    try {
      const done = await ask({ url, bytes, part, options }, have, asked, watch, onDisk => {
        moved = true;
        options.onBytes?.(onDisk);
      });
      if (done) return;
    } catch (error) {
      watch.stop();
      await waitItOut(watch.cause(error), moved, options);
    } finally {
      watch.stop();
    }
  }
}

/** A file's SHA-256, in hex. */
export async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
