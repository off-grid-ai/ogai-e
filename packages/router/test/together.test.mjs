// Several models in memory at once: how each loads so that they all fit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../dist/index.js';
const { ALL_GPU_LAYERS, placeTogether, planTogether, togetherGpuMemory, togetherThreads } = pkg;

// The computer the plan was proven on: 96 GB of graphics memory, 1.5 TB of RAM, 128 cores seen but a 13.6-core quota.
const pod = { gpuMemoryGb: 96, unifiedMemory: false, totalRamGb: 1500, usableCores: 13 };
const moe = (id, weightsGb, mmprojGb = 0) => ({ id, weightsGb, mmprojGb, isMoe: true, layers: 48 });
const dense = (id, weightsGb, layers = 64) => ({ id, weightsGb, mmprojGb: 0, isMoe: false, layers });
const sixModels = [
  dense('qwen3.8-27b', 28),
  moe('minicpm-v-4.7', 36, 1),
  moe('flint', 26),
  moe('hy-memory', 32),
  moe('lfm2.5', 25),
  moe('sage-a1.5', 24)
];

test('six models stay together by moving experts to the CPU, two threads each', () => {
  const plan = placeTogether(pod, sixModels);
  assert.equal(plan.fits, true);
  assert.equal(plan.reason, undefined);
  const [whole, ...mixtures] = plan.models;
  assert.deepEqual([whole.nGpuLayers, whole.nCpuMoe], [ALL_GPU_LAYERS, 0]);
  for (const { nCpuMoe } of mixtures) assert.ok(nCpuMoe > 0 && nCpuMoe < 48);
  assert.ok(plan.gpuUsedGb <= plan.gpuBudgetGb);
  assert.ok(plan.models.every(m => m.threads === 2 && m.poll === 0 && m.ctxSize === 16_384));
  assert.ok(plan.threadsTotal <= 13);
});

test('a set that fits sits on the GPU whole, with an exact cache', () => {
  const plan = placeTogether(pod, [dense('a', 8, 32), moe('b', 12)]);
  assert.equal(plan.fits, true);
  assert.ok(plan.models.every(m => m.nGpuLayers === ALL_GPU_LAYERS && m.nCpuMoe === 0 && m.kvCacheType === 'f16'));
  assert.equal(plan.ramUsedGb, 0);
});

test('with no experts to move, whole layers go to the CPU', () => {
  const plan = placeTogether({ ...pod, gpuMemoryGb: 24 }, [dense('a', 16, 40), dense('b', 12, 40)]);
  assert.equal(plan.fits, true);
  assert.ok(plan.models.some(m => m.nGpuLayers < 40));
  assert.ok(plan.gpuUsedGb <= plan.gpuBudgetGb);
  assert.ok(plan.ramUsedGb > 0);
});

test('on shared memory the cache is made smaller before giving up', () => {
  // A 32 GB Mac: two 8.5 GB models fit its 24 GB with q8_0, not with f16.
  const mac = { gpuMemoryGb: 24, unifiedMemory: true, totalRamGb: 32, usableCores: 10 };
  const plan = placeTogether(mac, [dense('a', 8.5, 36), dense('b', 8.5, 36)]);
  assert.equal(plan.fits, true);
  assert.ok(plan.models.every(m => m.kvCacheType === 'q8_0' && m.nCpuMoe === 0 && m.nGpuLayers === ALL_GPU_LAYERS));
});

test('a set that does not fit says so, with the closest try', () => {
  const plan = placeTogether({ ...pod, gpuMemoryGb: 24, totalRamGb: 32 }, sixModels);
  assert.equal(plan.fits, false);
  assert.equal(plan.reason, 'memory');
  assert.match(plan.message, /do not fit/);
  assert.equal(plan.models.length, 6);
  assert.ok(plan.ramUsedGb > plan.ramBudgetGb);
});

test('more models than cores do not fit', () => {
  const plan = placeTogether({ ...pod, usableCores: 4 }, sixModels);
  assert.equal(plan.fits, false);
  assert.equal(plan.reason, 'cpu');
  assert.match(plan.message, /6 models need at least 6 CPU cores/);
});

test('without a GPU every model runs from RAM', () => {
  const plan = placeTogether({ gpuMemoryGb: null, unifiedMemory: false, totalRamGb: 64, usableCores: 16 }, [
    dense('a', 5, 32),
    moe('b', 10)
  ]);
  assert.equal(plan.fits, true);
  assert.ok(plan.models.every(m => m.nGpuLayers === 0 && m.gpuGb === 0 && m.threads === 8));
  assert.equal(plan.gpuBudgetGb, 0);
});

test('memory other models hold is left to them', () => {
  const alone = placeTogether(pod, [moe('a', 40)]);
  const beside = placeTogether({ ...pod, reservedGpuGb: 60 }, [moe('a', 40)]);
  assert.equal(alone.models[0].nCpuMoe, 0);
  assert.equal(beside.gpuBudgetGb, alone.gpuBudgetGb - 60);
  assert.ok(beside.models[0].nCpuMoe > 0);
});

test('the cache is sized from the model’s own shape when its header gives one', () => {
  const kvShape = { attentionLayers: 8, kvHeads: 4, keyDim: 256, valueDim: 256 };
  const [{ gpuGb }] = placeTogether(pod, [{ ...dense('a', 4, 32), kvShape }]).models;
  // 16K tokens x 8 layers x 4 heads x (256 + 256) x 2 bytes = 0.5 GB, plus 4 GB and the 1.5 GB buffer.
  assert.ok(Math.abs(gpuGb - 6) < 0.05);
});

test('an empty set plans nothing', () => {
  const plan = placeTogether(pod, []);
  assert.deepEqual([plan.fits, plan.models, plan.threadsTotal], [true, [], 0]);
});

const linux = { platform: 'linux', arch: 'x64', gpuPresent: true, totalRamGb: 1500 };
const none = { gpuMemoryGb: null, unifiedMemory: false };

test('a card of its own counts for the memory it reports', () =>
  assert.deepEqual(togetherGpuMemory({ ...linux, reportedGpuGb: 96 }), { gpuMemoryGb: 96, unifiedMemory: false }));

test('memory a GPU shares with the computer counts once', () => {
  const spark = { ...linux, arch: 'arm64', totalRamGb: 128 };
  const shared = togetherGpuMemory({ ...spark, reportedGpuGb: 119 });
  assert.deepEqual(shared, { gpuMemoryGb: 96, unifiedMemory: true });
  // nvidia-smi reports no memory on GB10: still one shared memory.
  assert.equal(togetherGpuMemory({ ...spark, reportedGpuGb: null }).unifiedMemory, true);
  const plan = placeTogether({ ...shared, totalRamGb: 128, usableCores: 20 }, sixModels);
  assert.equal(plan.fits, false);
  assert.ok(plan.models.every(m => m.nCpuMoe === 0));
});

test('a Mac shares its memory, an Intel Mac runs on its processor, and no GPU is no GPU', () => {
  const mac = { ...linux, platform: 'darwin', reportedGpuGb: null, totalRamGb: 64 };
  assert.deepEqual(togetherGpuMemory({ ...mac, arch: 'arm64' }), { gpuMemoryGb: 48, unifiedMemory: true });
  assert.deepEqual(togetherGpuMemory(mac), none);
  assert.deepEqual(togetherGpuMemory({ ...linux, gpuPresent: false, reportedGpuGb: null }), none);
});

test('the cores are shared evenly, from one to eight threads a model', () =>
  assert.deepEqual(
    [togetherThreads(13, 6), togetherThreads(64, 2), togetherThreads(2, 2), togetherThreads(8, 0)],
    [2, 8, 1, 0]
  ));

test('each model comes with the settings to load it with', () => {
  const { models, gpu, threads } = planTogether(pod, sixModels);
  const [whole, mixture] = models;
  assert.deepEqual(whole.settings, {
    context: 16_384,
    kv_cache: whole.settings.kv_cache,
    flash_attention: true,
    gpu_layers: ALL_GPU_LAYERS,
    threads: 2,
    busy_wait: 0,
    parallel: 1,
    keep_loaded: true
  });
  assert.ok(mixture.settings.cpu_experts > 0);
  assert.ok(gpu.used_gb <= gpu.budget_gb);
  assert.equal(threads, 12);
});
