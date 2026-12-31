import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOptions } from '../dist/index.js';

test('named settings become the engine flags they stand for', () => {
  const options = loadOptions('llamacpp', {
    context: 16384,
    parallel: 2,
    kv_cache: 'q8_0',
    gpu_layers: 20,
    threads: 6
  });
  assert.equal(options.ctx_size, 16384);
  assert.equal(options.parallel_requests, 2);
  assert.match(options.llamacpp_args, /-ngl 20/);
  assert.match(options.llamacpp_args, /--cache-type-k q8_0 --cache-type-v q8_0 --flash-attn on/);
});

test('a second model speeds up writing, on the same layers as the first', () => {
  const { llamacpp_args } = loadOptions('llamacpp', {
    gpu_layers: 0,
    speculative: { kind: 'draft', model: '/my models/small.gguf', max: 4 }
  });
  assert.match(llamacpp_args, /--spec-type draft-simple --spec-draft-n-max 4/);
  // The engine refuses the file as a flag: it is given as one of the model's own files (loader.test.mjs).
  assert.doesNotMatch(llamacpp_args, /small\.gguf/);
  assert.match(llamacpp_args, /--spec-draft-ngl 0/);
});

test('nothing a caller sends can start another engine flag', () => {
  const refused = settings => assert.throws(() => loadOptions('llamacpp', settings), { status: 400 });
  refused({ llamacpp_args: '--log-file /etc/x' });
  refused({ threads: '4 --log-file /etc/x' });
  refused({ kv_cache: 'f16 --log-file /etc/x' });
  refused({ device: 'cpu --log-file' });
  refused({ speculative: { kind: 'draft', model: 'a" --log-file "/etc/x' } });
  refused({ batch: 0 });
});

test('a LiteRT model takes its chip and context, and says no to llama.cpp settings', () => {
  assert.deepEqual(loadOptions('litert', { device: 'gpu', context: 4096 }), { litert_backend: 'gpu', ctx_size: 4096 });
  assert.throws(() => loadOptions('litert', { kv_cache: 'q8_0' }), /llama\.cpp/);
});

test('each half of the conversation memory can have its own size, and the chip its own batch', () => {
  const { llamacpp_args } = loadOptions('llamacpp', {
    kv_cache: { k: 'q8_0', v: 'f16' },
    batch: 2048,
    micro_batch: 1024
  });
  assert.match(llamacpp_args, /--cache-type-k q8_0 --cache-type-v f16/);
  assert.match(llamacpp_args, /-b 2048 -ub 1024/);
  assert.match(llamacpp_args, /--flash-attn on/);
  assert.throws(() => loadOptions('llamacpp', { kv_cache: { k: 'q8_0' } }), /kv_cache/);
  assert.throws(() => loadOptions('llamacpp', { speculative: { kind: 'eagle3' } }), /second model/);
});

test('chats can share one context, or each have their own', () => {
  const shared = loadOptions('llamacpp', { context: 16384, parallel: 4, shared_context: true });
  assert.equal(shared.ctx_size, 16384);
  assert.equal(shared.parallel_requests, 0);
  assert.match(shared.llamacpp_args, /--parallel 4 --kv-unified/);
  const own = loadOptions('llamacpp', { context: 16384, parallel: 4 });
  assert.equal(own.parallel_requests, 4);
  assert.doesNotMatch(own.llamacpp_args, /--parallel|--kv-unified/);
});

test('layers can differ by chip, and only the chip it loads on counts', () => {
  const gpu_layers = { cuda: 99, vulkan: 20 };
  assert.match(loadOptions('llamacpp', { device: 'vulkan', gpu_layers }).llamacpp_args, /-ngl 20/);
  assert.doesNotMatch(loadOptions('llamacpp', { device: 'cpu', gpu_layers }).llamacpp_args, /-ngl/);
  assert.throws(() => loadOptions('llamacpp', { device: 'cpu', gpu_layers: { cuda: -1 } }), { status: 400 });
});

test('flash attention can be left to the engine, and a word it does not know is refused', () => {
  assert.match(loadOptions('llamacpp', { flash_attention: 'auto' }).llamacpp_args, /--flash-attn auto/);
  assert.throws(() => loadOptions('llamacpp', { flash_attention: 'maybe' }), { status: 400 });
});
