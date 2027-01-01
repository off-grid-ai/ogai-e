import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDownloadRetry,
  DOWNLOAD_RETRY_BUDGET_MS,
  downloadProblem,
  downloadRetryDelayMs,
  isStorageCapacityError,
  isTransientDownloadError,
  isTransientDownloadFailure,
  NETWORK_UNAVAILABLE_MESSAGE,
  SERVER_BUSY_MESSAGE,
  STORAGE_FULL_MESSAGE,
  waitUnlessAborted
} from '../dist/index.js';

const caused = (message, code) => Object.assign(new TypeError(message), { cause: { code } });

test('a dropped connection and a busy server are waited out; disk, missing files and bad bytes are not', () => {
  for (const error of [
    new TypeError('fetch failed'),
    new TypeError('terminated'),
    caused('fetch failed', 'ECONNRESET'),
    caused('x', 'EAI_AGAIN'),
    new Error('HTTP 503 for model.gguf'),
    new Error('HTTP 429 for model.gguf')
  ])
    assert.equal(isTransientDownloadError(error), true, error.message);
  for (const error of [
    new Error('HTTP 404 for model.gguf'),
    caused('write', 'ENOSPC'),
    new Error('Not enough disk space.'),
    'fetch failed'
  ])
    assert.equal(isTransientDownloadError(error), false, String(error));
});

test('a download an earlier run gave up on resumes by what it said then', () => {
  for (const said of ['fetch failed', NETWORK_UNAVAILABLE_MESSAGE, SERVER_BUSY_MESSAGE, 'HTTP 502 for model.gguf'])
    assert.equal(isTransientDownloadFailure(said), true, said);
  for (const said of [STORAGE_FULL_MESSAGE, 'HTTP 404 for model.gguf', undefined])
    assert.equal(isTransientDownloadFailure(said), false, String(said));
});

test('what a person hears names the network, the disk or the server, and nothing else is reworded', () => {
  assert.equal(downloadProblem(caused('fetch failed', 'ENOTFOUND')), NETWORK_UNAVAILABLE_MESSAGE);
  assert.equal(downloadProblem(Object.assign(new Error('write'), { code: 'EDQUOT' })), STORAGE_FULL_MESSAGE);
  assert.equal(downloadProblem(new Error('HTTP 503 for model.gguf')), SERVER_BUSY_MESSAGE);
  assert.equal(downloadProblem(new Error('ENOSPC: no space left on device')), undefined);
  assert.equal(isStorageCapacityError(Object.assign(new Error('denied'), { code: 'EACCES' })), false);
});

test('it backs off to once a minute, and gives up after ten minutes online without a byte', t => {
  assert.deepEqual([0, 1, 2, 3, 9].map(downloadRetryDelayMs), [5_000, 15_000, 30_000, 60_000, 60_000]);
  t.mock.timers.enable({ apis: ['Date'] });
  let online = false;
  const retry = createDownloadRetry(() => online);
  const dropped = new TypeError('terminated');
  t.mock.timers.tick(DOWNLOAD_RETRY_BUDGET_MS * 2);
  assert.match(retry.next(dropped).waiting, /^Waiting for the internet/, 'time offline never counts');
  online = true;
  assert.match(retry.next(dropped).waiting, /keeps trying by itself/);
  t.mock.timers.tick(DOWNLOAD_RETRY_BUDGET_MS);
  assert.equal(retry.next(dropped), null);
  retry.progressed();
  assert.equal(retry.next(dropped).delayMs, 5_000);
});

test('a wait ends at once when the download is stopped', async () => {
  const stop = new AbortController();
  const wait = waitUnlessAborted(60_000, stop.signal);
  stop.abort();
  await assert.rejects(wait, { name: 'AbortError' });
  await waitUnlessAborted(1, new AbortController().signal);
});
