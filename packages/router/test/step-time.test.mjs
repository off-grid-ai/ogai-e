import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planRoute,
  runRoute,
  phoneEngines,
  unsizedModel,
  stepShape,
  expectedStepMs,
  ENGINE_SPEED_SEED,
  DEFAULT_STEP_REPLY_TOKENS
} from '../dist/index.mjs';

const pixel = { os: 'android', vendor: 'tensor', hexagon: false, opencl: false, tensorTpu: true };
const snapdragon = { os: 'android', vendor: 'qualcomm', hexagon: true, opencl: true };
// One chat model shipped both as a GGUF (llama.cpp) and as a .litertlm (LiteRT-LM), as the Pixel catalog does.
const both = {
  id: 'gemma-3-1b',
  types: ['chat'],
  files: [
    { format: 'gguf', bytes: 7e8 },
    { format: 'litertlm', bytes: 1e9 }
  ]
};
const chat = (params, text = 'hi') => ({
  type: 'chat',
  model: 'gemma-3-1b',
  input: { messages: [{ role: 'user', content: text }] },
  params
});

test('a Pixel sends a long prompt with a short reply to the TPU, and a chat to the CPU', () => {
  const ctx = { ...phoneEngines(pixel), model: both };
  const summary = planRoute(chat({ prompt_tokens: 3300, max_tokens: 30 }), ctx);
  assert.equal(summary.steps[0].device, 'tensor-tpu');
  assert.match(summary.steps[0].why, /3,300 prompt tokens at 458\/s \+ 30 reply tokens at 17.1\/s/);
  const talk = planRoute(chat({ prompt_tokens: 200, max_tokens: 256 }), ctx);
  assert.equal(talk.steps[0].device, 'cpu');
  assert.equal(talk.steps[0].runtime, 'llama.cpp');
  // The TPU stays as the fallback, so a chat that can't start on the CPU still answers.
  assert.ok(talk.steps.some(s => s.device === 'tensor-tpu'));
});

test('on a Snapdragon the Hexagon NPU wins every shape: it reads and writes faster than the CPU', () => {
  const ctx = { ...phoneEngines(snapdragon), model: unsizedModel('chat', 'gemma-3-1b', 'gguf') };
  for (const [p, n] of [
    [20, 1000],
    [4000, 20],
    [256, 256]
  ]) {
    const plan = planRoute(chat({ prompt_tokens: p, max_tokens: n }), ctx);
    assert.equal(plan.steps[0].device, 'hexagon', `${p}/${n}`);
  }
});

test('a long prompt moves Snapdragon from the CPU to the Adreno GPU once the NPU is gone', () => {
  const ctx = { ...phoneEngines({ ...snapdragon, hexagon: false }), model: unsizedModel('chat', 'm', 'gguf') };
  assert.equal(planRoute(chat({ prompt_tokens: 200, max_tokens: 256 }), ctx).steps[0].device, 'cpu');
  assert.equal(planRoute(chat({ prompt_tokens: 8000, max_tokens: 256 }), ctx).steps[0].device, 'opencl');
});

test('ran_on carries why the chip was picked', async () => {
  const ctx = { ...phoneEngines(pixel), model: both };
  const plan = planRoute(chat({ prompt_tokens: 3300, max_tokens: 30 }), ctx);
  const { meta } = await runRoute(plan, async () => 'ok');
  assert.equal(meta.device, 'tensor-tpu');
  assert.match(meta.why, /^expected \d+\.\d s: /);
});

test('a chip that already holds the model saves its load time', () => {
  const speeds = [
    {
      deviceClass: 'pixel-tensor',
      type: 'chat',
      runtime: 'llama.cpp',
      device: 'cpu',
      readTokS: 300,
      writeTokS: 30,
      loadMs: 4000,
      source: 'test'
    },
    {
      deviceClass: 'pixel-tensor',
      type: 'chat',
      runtime: 'litert-lm',
      device: 'tensor-tpu',
      readTokS: 300,
      writeTokS: 25,
      loadMs: 0,
      source: 'test'
    }
  ];
  const ctx = { ...phoneEngines(pixel), model: both, speeds };
  const req = chat({ prompt_tokens: 100, max_tokens: 100 });
  assert.equal(planRoute(req, ctx).steps[0].device, 'tensor-tpu', 'cold: the CPU pays 4 s to load');
  const warm = planRoute(req, { ...ctx, loaded: [{ runtime: 'llama.cpp', device: 'cpu' }] });
  assert.equal(warm.steps[0].device, 'cpu', 'warm: the faster writer wins');
  assert.doesNotMatch(warm.steps[0].why, /load/);
});

test('a person pinning a device or an order still wins over step time', () => {
  const ctx = { ...phoneEngines(pixel), model: both };
  const req = { ...chat({ prompt_tokens: 3300, max_tokens: 30 }), provider: { prefer_devices: ['cpu'] } };
  assert.equal(planRoute(req, ctx).steps[0].device, 'cpu');
});

test('cells with no measured speed keep the rank order', () => {
  const mtk = { os: 'android', vendor: 'mediatek', hexagon: false, opencl: false };
  const plan = planRoute(chat({ prompt_tokens: 3000, max_tokens: 10 }), { ...phoneEngines(mtk), model: both });
  assert.ok(plan.steps.length > 0);
  assert.ok(plan.steps.every(s => s.expected_ms === undefined && s.why === undefined));
});

test('stepShape counts the prompt (or takes the host count) and plans the reply from max_tokens', () => {
  assert.deepEqual(stepShape(chat(undefined, 'x'.repeat(400))), {
    promptTokens: 100,
    replyTokens: DEFAULT_STEP_REPLY_TOKENS
  });
  assert.deepEqual(stepShape(chat({ prompt_tokens: 5, max_tokens: 9 }, 'x'.repeat(400))), {
    promptTokens: 5,
    replyTokens: 9
  });
  assert.equal(stepShape(chat({ max_completion_tokens: 7 })).replyTokens, 7);
});

test('every seeded speed is positive and cites its run', () => {
  for (const row of ENGINE_SPEED_SEED) {
    assert.ok(row.readTokS > 0 && row.writeTokS > 0 && row.source, JSON.stringify(row));
  }
  const tpu = ENGINE_SPEED_SEED.find(r => r.device === 'tensor-tpu');
  // 3,300 / 458 + 30 / 17.1 = 8.96 s
  assert.equal(Math.round(expectedStepMs({ promptTokens: 3300, replyTokens: 30 }, tpu, true)), 8960);
});

// Pixel 11 (Tensor G6, Android 17): Google's own G6 build of Gemma 4 E2B reads 5,816 and writes 44.6 tok/s on the
// TPU, against 281 / 20.0 on the CPU, so the TPU wins every shape for that model.
const e2b = {
  id: 'gemma-4-E2B-it',
  types: ['chat'],
  files: [
    { format: 'gguf', bytes: 3.1e9 },
    { format: 'litertlm', bytes: 3.5e9 }
  ]
};
const g6 = { ...pixel, chip: 'tensor-g6' };
const e2bChat = params => ({ ...chat(params), model: 'gemma-4-E2B-it' });

test('a Pixel 11 sends Gemma 4 E2B to the TPU for a chat and for a long prompt', () => {
  const ctx = { ...phoneEngines(g6), model: e2b };
  assert.equal(ctx.inventory.chip, 'tensor-g6');
  for (const [p, n] of [
    [20, 1000],
    [200, 256],
    [4000, 20]
  ]) {
    const plan = planRoute(e2bChat({ prompt_tokens: p, max_tokens: n }), ctx);
    assert.equal(plan.steps[0].device, 'tensor-tpu', `${p}/${n}`);
  }
  const plan = planRoute(e2bChat({ prompt_tokens: 256, max_tokens: 256 }), ctx);
  assert.match(plan.steps[0].why, /at 5,816\/s \+ 256 reply tokens at 44.6\/s/);
  assert.ok(
    plan.steps.some(s => s.device === 'cpu'),
    'the CPU stays as the fallback'
  );
});

test('a Pixel 11 keeps a Gemma 3 1B chat on the CPU: its G6 TPU build writes slower', () => {
  const ctx = { ...phoneEngines(g6), model: both };
  const talk = planRoute(chat({ prompt_tokens: 200, max_tokens: 256 }), ctx);
  assert.equal(talk.steps[0].device, 'cpu');
  assert.match(talk.steps[0].why, /56.7\/s/);
});

test('a Pixel 10 never uses the Pixel 11 rows', () => {
  const ctx = { ...phoneEngines(pixel), model: e2b };
  assert.equal(ctx.inventory.chip, undefined);
  const talk = planRoute(e2bChat({ prompt_tokens: 200, max_tokens: 256 }), ctx);
  assert.equal(talk.steps[0].device, 'cpu');
  assert.match(talk.steps[0].why, /36.9\/s/);
});
