import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planRoute,
  runRoute,
  EngineStepError,
  effectiveSort,
  vllmEngines,
  THROUGHPUT_FROM_CONCURRENCY,
  ENGINE_THROUGHPUT_SEED
} from '../dist/index.mjs';

const GB = 1e9;
// One model, two files: GGUF for llama.cpp, safetensors for vLLM.
const qwen4b = {
  id: 'qwen3-4b',
  types: ['chat'],
  files: [
    { format: 'gguf', bytes: 2.5 * GB, bits: 4.5 },
    { format: 'safetensors', bytes: 8 * GB, bits: 16 }
  ]
};
const llama = {
  runtime: 'llama.cpp',
  types: ['chat', 'embed', 'rerank'],
  formats: ['gguf'],
  devices: ['cuda', 'vulkan', 'cpu']
};
const vllm = vllmEngines({ platform: 'linux', nvidia: true, rocm: false, installed: true }).capability;
const box = {
  deviceClass: 'nvidia-pc',
  devices: [
    { device: 'cuda', usable: true, memoryBytes: 96 * GB },
    { device: 'vulkan', usable: true },
    { device: 'cpu', usable: true }
  ]
};
const chat = (extra = {}) => ({
  type: 'chat',
  model: qwen4b.id,
  input: { messages: [{ role: 'user', content: 'hi' }] },
  ...extra
});
const pairs = plan => plan.steps.map(s => `${s.runtime}/${s.device}/${s.format}`);
const ctx = (extra = {}) => ({ model: qwen4b, capabilities: [llama, vllm], inventory: box, ...extra });

test('one person: llama.cpp on CUDA first, vLLM next on the same card', () => {
  const plan = planRoute(chat(), ctx());
  assert.deepEqual(pairs(plan).slice(0, 2), ['llama.cpp/cuda/gguf', 'vllm/cuda/safetensors']);
});

test('sort throughput puts vLLM first, llama.cpp CUDA right behind it', () => {
  const plan = planRoute(chat({ provider: { sort: 'throughput' } }), ctx());
  assert.deepEqual(pairs(plan).slice(0, 2), ['vllm/cuda/safetensors', 'llama.cpp/cuda/gguf']);
  assert.deepEqual(pairs(plan).slice(-1), ['llama.cpp/cpu/gguf']);
});

test("a busy host ranks for throughput on its own; the request's own sort still wins", () => {
  const busy = THROUGHPUT_FROM_CONCURRENCY;
  assert.equal(effectiveSort({}, { concurrency: busy }), 'throughput');
  assert.equal(effectiveSort({}, { concurrency: busy - 1 }), 'speed');
  assert.equal(pairs(planRoute(chat(), ctx({ concurrency: busy })))[0], 'vllm/cuda/safetensors');
  assert.equal(
    pairs(planRoute(chat({ provider: { sort: 'speed' } }), ctx({ concurrency: busy })))[0],
    'llama.cpp/cuda/gguf'
  );
});

test('a GGUF-only model never goes to vLLM, even under load, and the plan says why', () => {
  const ggufOnly = { ...qwen4b, files: [qwen4b.files[0]] };
  const plan = planRoute(chat({ provider: { sort: 'throughput' } }), ctx({ model: ggufOnly }));
  assert.equal(pairs(plan)[0], 'llama.cpp/cuda/gguf');
  assert.ok(plan.rejected.some(r => r.runtime === 'vllm' && r.code === 'format-unsupported'));
});

test('vLLM failing to start falls back to llama.cpp and the reply names why', async () => {
  const plan = planRoute(chat({ provider: { sort: 'throughput' } }), ctx());
  const { meta } = await runRoute(plan, async step => {
    if (step.runtime === 'vllm') throw new EngineStepError('vLLM did not start: CUDA out of memory');
    return 'ok';
  });
  assert.equal(meta.engine, 'llama.cpp');
  assert.deepEqual(meta.fallback_from, [
    { engine: 'vllm', device: 'cuda', reason: 'vLLM did not start: CUDA out of memory' }
  ]);
});

test('vLLM on a Mac, without a GPU or not installed: unavailable with the reason', () => {
  assert.equal(
    vllmEngines({ platform: 'darwin', nvidia: false, rocm: false, installed: false }).unavailable[0].reason.code,
    'unsupported-os'
  );
  assert.equal(
    vllmEngines({ platform: 'linux', nvidia: false, rocm: false, installed: true }).unavailable[0].reason.code,
    'no-device'
  );
  const missing = vllmEngines({
    platform: 'linux',
    nvidia: true,
    rocm: true,
    installed: false,
    reason: 'pip install failed'
  });
  assert.deepEqual(
    missing.unavailable.map(u => [u.device, u.reason.code]),
    [
      ['cuda', 'not-installed'],
      ['rocm', 'not-installed']
    ]
  );
  assert.deepEqual(
    vllmEngines({ platform: 'linux', wsl: true, nvidia: false, rocm: true, installed: true }).capability.devices,
    ['rocm']
  );
});

test('every throughput row cites a source', () => {
  for (const row of ENGINE_THROUGHPUT_SEED) assert.ok(row.source.length > 0);
});
