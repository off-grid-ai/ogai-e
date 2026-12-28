// The README's example, run as written: if this fails, the README is wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, runRoute, ENGINE_RANKING_SEED, EngineStepError } from '../dist/index.mjs';

const request = { type: 'chat', model: 'qwen3.5-9b', input: { messages: [{ role: 'user', content: 'hi' }] } };
const context = {
  model: {
    id: 'qwen3.5-9b',
    types: ['chat'],
    files: [
      { format: 'mlx', bytes: 5.2e9 },
      { format: 'gguf', bytes: 5.6e9 }
    ]
  },
  capabilities: [
    { runtime: 'mlx', types: ['chat'], formats: ['mlx'], devices: ['metal'] },
    { runtime: 'llama.cpp', types: ['chat'], formats: ['gguf'], devices: ['metal', 'cpu'] }
  ],
  inventory: {
    deviceClass: 'mac-apple-silicon',
    devices: [
      { device: 'metal', usable: true },
      { device: 'cpu', usable: true }
    ]
  },
  ranking: ENGINE_RANKING_SEED
};

test('the README plan: MLX on Metal, then llama.cpp on Metal, then the CPU', async () => {
  const plan = planRoute(request, context);
  assert.deepEqual(
    plan.steps.map(s => `${s.runtime}/${s.device}`),
    ['mlx/metal', 'llama.cpp/metal', 'llama.cpp/cpu']
  );
  const engines = { mlx: { run: async () => 'hello' }, 'llama.cpp': { run: async () => 'hi' } };
  const { value, meta } = await runRoute(plan, step => engines[step.runtime].run(step));
  assert.equal(value, 'hello');
  assert.deepEqual(meta, { engine: 'mlx', device: 'metal', format: 'mlx', fallback_from: [] });
});

test('the README fallback: a step that fails before output is named in fallback_from', async () => {
  const plan = planRoute(request, context);
  const engines = {
    mlx: {
      run: async () => {
        throw new EngineStepError('MLX could not load the model');
      }
    },
    'llama.cpp': { run: async () => 'hi' }
  };
  const { meta } = await runRoute(plan, step => engines[step.runtime].run(step));
  assert.deepEqual(meta, {
    engine: 'llama.cpp',
    device: 'metal',
    format: 'gguf',
    fallback_from: [{ engine: 'mlx', device: 'metal', reason: 'MLX could not load the model' }]
  });
});
