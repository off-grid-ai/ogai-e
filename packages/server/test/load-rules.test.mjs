import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreQuota, fillIn } from '../dist/index.js';

const GB = 2 ** 30;
const HERE = { files: { main: '/models/chat.gguf' }, totalRamBytes: 64 * GB, logicalCores: 16, coreQuota: null };

test('a setting the caller made is never replaced', () => {
  const asked = {
    checkpoint_step: 512,
    prompt_cache_mib: 100,
    threads: 3,
    parallel: 4,
    batch: 700,
    image_min_tokens: 64,
    speculative: { kind: 'mtp', max: 5 }
  };
  const facts = {
    files: { main: 'UI-TARS.gguf', mmproj: 'eyes.gguf' },
    totalRamBytes: 8 * GB,
    logicalCores: 16,
    coreQuota: 4
  };
  assert.deepEqual(fillIn(asked, facts), asked);
});

test('a small computer keeps fewer old prompts in memory, and a big one the engine’s own amount', () => {
  const kept = gb => fillIn({}, { ...HERE, totalRamBytes: gb * GB }).prompt_cache_mib;
  assert.deepEqual([2, 8, 16, 32, 64].map(kept), [1024, 2048, 4096, undefined, undefined]);
});

test('chats that share a model read in wide batches; one chat keeps the engine’s own', () => {
  const { batch, micro_batch } = fillIn({ parallel: 4 }, HERE);
  assert.deepEqual([batch, micro_batch], [2048, 2048]);
  assert.equal('batch' in fillIn({ parallel: 1 }, HERE), false);
});

test('a model whose experts do not all fit on the chip reads in wide batches, unless its layers were placed by hand', () => {
  const batches = asked => {
    const { batch, micro_batch } = fillIn(asked, { ...HERE, expertsSpill: true });
    return [batch, micro_batch];
  };
  assert.deepEqual(batches({}), [2048, 2048]);
  assert.deepEqual(batches({ batch: 512 }), [512, undefined]);
  assert.deepEqual(batches({ gpu_layers: 20 }), [undefined, undefined]);
  assert.deepEqual(batches({ cpu_experts: 8 }), [undefined, undefined]);
});

test('a model that points at the screen sees enough of it, when it can see', () => {
  const tokens = files => fillIn({}, { ...HERE, files }).image_min_tokens;
  assert.equal(tokens({ main: 'C:\\models\\UI-TARS-1.5-7B-Q4.gguf', mmproj: 'eyes.gguf' }), 1024);
  assert.equal(tokens({ main: '/models/UI-TARS-1.5-7B-Q4.gguf' }), undefined);
  assert.equal(
    tokens({ main: '/models/holo1/llava.gguf', mmproj: 'eyes.gguf' }),
    undefined,
    'a folder is not the model'
  );
});

test('a container’s limit sets the threads', () => {
  assert.equal(fillIn({}, { ...HERE, coreQuota: 13.6 }).threads, 6);
  assert.equal(fillIn({}, { ...HERE, coreQuota: 0.5 }).threads, 1);
  assert.equal('threads' in fillIn({}, HERE), false);
  const files = contents => file => contents[file.split('/').at(-1)] ?? null;
  assert.equal(coreQuota(files({ 'cpu.max': '1360000 100000\n' })), 13.6);
  assert.equal(coreQuota(files({ 'cpu.max': 'max 100000\n' })), null);
  assert.equal(coreQuota(files({ 'cpu.cfs_quota_us': '200000\n', 'cpu.cfs_period_us': '100000\n' })), 2);
  assert.equal(coreQuota(files({ 'cpu.cfs_quota_us': '-1\n', 'cpu.cfs_period_us': '100000\n' })), null);
  assert.equal(coreQuota(files({})), null);
});

test('a model that writes ahead by itself writes three tokens ahead', () => {
  assert.deepEqual(fillIn({ speculative: { kind: 'mtp' } }, HERE).speculative, { kind: 'mtp', max: 3 });
  assert.deepEqual(fillIn({ speculative: { kind: 'ngram' } }, HERE).speculative, { kind: 'ngram' });
});
