// When a download waits and tries again, when it gives up, and what it says about either: one rule for every download.
const NETWORK_UNAVAILABLE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH']);
const STORAGE_CAPACITY_CODES = new Set(['ENOSPC', 'EDQUOT']);

export const STORAGE_FULL_MESSAGE = 'Not enough disk space to finish this download. Free some space, then try again.';
export const NETWORK_UNAVAILABLE_MESSAGE =
  'Unable to download model: network unavailable. Check your connection and retry.';
export const CONNECTION_LOST_MESSAGE = 'The connection dropped. Try again to carry on from here.';
export const SERVER_BUSY_MESSAGE = "The download server isn't answering. Try again in a few minutes.";

/** The server answered with an error instead of the file. */
export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    what: string
  ) {
    super(`HTTP ${status} for ${what}`);
  }
}

/** Nothing arrived for as long as the download allows. */
export class StalledDownload extends Error {
  constructor() {
    super('The download stalled. Resume it to continue.');
  }
}

/** The code of an error, or of the one that caused it: fetch wraps the socket's. */
function errorCode(error: unknown): unknown {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } | null };
  return code ?? cause?.code;
}

const codeIn = (error: unknown, codes: ReadonlySet<string>): boolean => {
  const code = errorCode(error);
  return typeof code === 'string' && codes.has(code);
};

/** Whether a failed write filled the disk or its quota. */
export const isStorageCapacityError = (error: unknown): boolean => codeIn(error, STORAGE_CAPACITY_CODES);

/** Whether a download failed because this computer could not reach the network at all. */
export const isNetworkUnavailable = (error: unknown): boolean => codeIn(error, NETWORK_UNAVAILABLE_CODES);

// A dropped connection, a reset socket or a busy server passes. Disk, integrity and other HTTP failures do not, so
// those fail at once.
const TRANSIENT_CODES = new Set([
  ...NETWORK_UNAVAILABLE_CODES,
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
]);
const TRANSIENT_MESSAGES = new Set([
  'fetch failed',
  'terminated',
  'socket hang up',
  // What this file says for them. A failed download keeps only its message, and resumes by it.
  NETWORK_UNAVAILABLE_MESSAGE,
  CONNECTION_LOST_MESSAGE,
  SERVER_BUSY_MESSAGE
]);
const TRANSIENT_HTTP = /^HTTP (408|425|429|5\d\d) /;

/** Whether a saved failure message names the network or a busy server, so the download can resume. */
export const isTransientDownloadFailure = (message: string | undefined): boolean =>
  message !== undefined && (TRANSIENT_MESSAGES.has(message) || TRANSIENT_HTTP.test(message));

/** Whether a download failure is the network or the server having a moment, worth waiting out. */
export const isTransientDownloadError = (error: unknown): boolean =>
  codeIn(error, TRANSIENT_CODES) || isTransientDownloadFailure(error instanceof Error ? error.message : undefined);

/** What to tell a person when the network, the server or the disk ended a download. Undefined for any other failure. */
export function downloadProblem(error: unknown): string | undefined {
  if (isNetworkUnavailable(error)) return NETWORK_UNAVAILABLE_MESSAGE;
  if (isStorageCapacityError(error)) return STORAGE_FULL_MESSAGE;
  if (!isTransientDownloadError(error)) return undefined;
  return error instanceof Error && TRANSIENT_HTTP.test(error.message) ? SERVER_BUSY_MESSAGE : CONNECTION_LOST_MESSAGE;
}

/** What a download says while it waits to try again. */
export const downloadWaitMessage = (online: boolean): string =>
  online
    ? "The download server isn't answering. It keeps trying by itself."
    : 'Waiting for the internet. It carries on by itself.';

const RETRY_DELAYS_MS = [5_000, 15_000, 30_000];
const RETRY_MAX_DELAY_MS = 60_000;
/** How long one file keeps retrying without a single new byte before the download fails. */
export const DOWNLOAD_RETRY_BUDGET_MS = 10 * 60_000;

/** The wait before retry number `attempt` (0-based): 5 s, 15 s, 30 s, then every minute. */
export const downloadRetryDelayMs = (attempt: number): number => RETRY_DELAYS_MS[attempt] ?? RETRY_MAX_DELAY_MS;

export interface DownloadRetry {
  /** Bytes arrived: the budget and the delays start again. */
  progressed: () => void;
  /** How long to wait after `error` and what to say meanwhile, or null to give up. */
  next: (error: unknown) => { delayMs: number; attempt: number; waiting: string } | null;
}

export function createDownloadRetry(isOnline: () => boolean): DownloadRetry {
  let lastProgressAt = Date.now();
  let attempts = 0;
  return {
    progressed: () => {
      lastProgressAt = Date.now();
      attempts = 0;
    },
    next: error => {
      // The computer can say it is online on Wi-Fi with no internet behind it.
      const online = isOnline() && !isNetworkUnavailable(error);
      // Time with no internet is not the download failing: only trying while online counts.
      if (!online) lastProgressAt = Date.now();
      const delayMs = downloadRetryDelayMs(attempts++);
      if (Date.now() + delayMs - lastProgressAt > DOWNLOAD_RETRY_BUDGET_MS) return null;
      return { delayMs, attempt: attempts, waiting: downloadWaitMessage(online) };
    }
  };
}

/** Waits `ms`, or rejects with an AbortError as soon as `signal` aborts. */
export function waitUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}
