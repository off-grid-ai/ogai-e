import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { checkpointBytes, noRoom } from '../dist/index.js';

const GB = 1024 ** 3;

test('a small model pulls even when the disk is short of the old flat floors', () => {
  assert.equal(noRoom('MiniLM', 90 * 1024 ** 2, os.tmpdir(), 'fix'), undefined);
});

test('a download bigger than the disk is refused with its size, the free space and the fix', () => {
  const why = noRoom('Giant', 10_000_000 * GB, os.tmpdir(), 'Set HF_HOME.');
  assert.match(why, /^Giant is \d+ GB and .+ has .+ free; it needs \d+ GB with room to spare\. Set HF_HOME\.$/);
});

test('a size the Hub would not give never blocks a pull', () => {
  assert.equal(noRoom('Private', undefined, os.tmpdir(), 'fix'), undefined);
});

test('a model that is a file on this disk is never looked up on the Hub, so its path stays here', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async url => {
    asked.push(String(url));
    return new Response(JSON.stringify({ siblings: [{ rfilename: 'ggml-base.bin', size: 5 }] }));
  });
  for (const file of ['/home/someone/models/ggml-base.bin', '../models/ggml-base.bin', 'C:/models/ggml-base.bin'])
    assert.equal(await checkpointBytes(file), undefined);
  assert.deepEqual(asked, []);
  assert.equal(await checkpointBytes('ggerganov/whisper.cpp:ggml-base.bin', undefined, {}), 5);
  assert.deepEqual(asked, ['https://huggingface.co/api/models/ggerganov/whisper.cpp?blobs=true']);
});
