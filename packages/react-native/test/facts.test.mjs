// The router's plan on real phones' reports: what runs where, and why a chip is off. No mocks: the same pure code the
// app runs, fed the identity and device list each phone reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { phoneFrom, RANKING } = require('../lib/facts.js');
const { planRoute } = require('@ogai/router');

const GB = 1024 ** 3;
const cpu = { backend: 'CPU', type: 'cpu', deviceName: 'CPU' };
const htp = { backend: 'HTP', type: 'gpu', deviceName: 'HTP0' };
const adreno = n => ({
  backend: 'OpenCL',
  type: 'gpu',
  deviceName: 'GPUOpenCL',
  description: `QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) ${n}`
});

const plan = (p, request) =>
  planRoute(
    { input: {}, ...request },
    {
      model: { id: request.model ?? 'm', types: [request.type], files: [{ format: 'gguf', bytes: 0 }] },
      capabilities: p.engines.capabilities,
      inventory: p.engines.inventory,
      ranking: RANKING
    }
  );
const devices = routePlan => routePlan.steps.map(s => `${s.runtime}/${s.device}`);

test('Galaxy S25 Ultra (8 Elite): NPU, GPU and CPU are all open to chat', () => {
  const p = phoneFrom(
    {
      os: 'android',
      socModel: 'SM8750',
      socManufacturer: 'QTI',
      hardware: 'qcom',
      model: 'SM-S938B',
      totalMemoryBytes: 12 * GB
    },
    [cpu, adreno(830), htp]
  );
  assert.equal(p.facts.hexagon, true);
  assert.equal(p.facts.opencl, true);
  assert.equal(p.hexagonArch, 79);
  assert.deepEqual(devices(plan(p, { type: 'chat' })).sort(), [
    'llama.cpp/cpu',
    'llama.cpp/hexagon',
    'llama.cpp/opencl'
  ]);
  assert.deepEqual(devices(plan(p, { type: 'chat', device: 'hexagon' })), ['llama.cpp/hexagon']);
  assert.deepEqual(devices(plan(p, { type: 'embed' })).sort(), [
    'llama.cpp/cpu',
    'llama.cpp/hexagon',
    'llama.cpp/opencl'
  ]);
  // Only what this package runs: no other chat engine leaks into the plan.
  const { capabilities } = p.engines;
  assert.ok(capabilities.filter(c => c.types.includes('chat')).every(c => c.runtime === 'llama.cpp'));
});

test('Galaxy S23 (8 Gen 2): the NPU is off for text, and says why', () => {
  const p = phoneFrom(
    { os: 'android', socModel: 'SM8550', socManufacturer: 'QTI', hardware: 'qcom', totalMemoryBytes: 8 * GB },
    [cpu, adreno(740), htp]
  );
  assert.equal(p.facts.hexagon, false);
  assert.ok(!devices(plan(p, { type: 'chat' })).includes('llama.cpp/hexagon'));
  const why = p.engines.unavailable.find(u => u.device === 'hexagon');
  assert.match(why.reason.detail, /not been checked yet/);
});

test('Galaxy S22 Ultra (8 Gen 1): the GPU is off for wrong answers', () => {
  const p = phoneFrom(
    { os: 'android', socModel: 'SM8450', socManufacturer: 'QTI', hardware: 'qcom', totalMemoryBytes: 12 * GB },
    [cpu, adreno(730)]
  );
  assert.equal(p.facts.opencl, false);
  assert.match(p.engines.unavailable.find(u => u.device === 'opencl').reason.detail, /wrong answers/);
  assert.deepEqual(devices(plan(p, { type: 'chat' })), ['llama.cpp/cpu']);
});

test('Pixel 9 (Tensor G4): the CPU, and the reasons the rest are off', () => {
  const p = phoneFrom(
    {
      os: 'android',
      socModel: 'Tensor G4',
      socManufacturer: 'Google',
      hardware: 'tokay',
      model: 'Pixel 9',
      totalMemoryBytes: 12 * GB
    },
    [cpu, { type: 'gpu', deviceName: 'Vulkan0', description: 'Mali-G715' }]
  );
  assert.equal(p.facts.vendor, 'tensor');
  assert.deepEqual(devices(plan(p, { type: 'chat' })), ['llama.cpp/cpu']);
});

test('iPhone: Metal first, then the CPU', () => {
  const p = phoneFrom({ os: 'ios', machine: 'iPhone18,2', totalMemoryBytes: 12 * GB }, [
    { type: 'gpu', deviceName: 'MTL0' },
    cpu
  ]);
  assert.equal(p.appleChip, 'A19');
  assert.deepEqual(devices(plan(p, { type: 'chat' })), ['llama.cpp/metal', 'llama.cpp/cpu']);
});

test('a phone without the native module still runs, on the CPU', () => {
  const p = phoneFrom({ os: 'android' }, [cpu, adreno(830), htp]);
  assert.deepEqual(devices(plan(p, { type: 'chat' })), ['llama.cpp/cpu']);
});

test('a file made for an NPU runs on that chip alone, once its checks passed; any other file runs everywhere', () => {
  const { liteRtNpuSocOf, liteRtRefusal, liteRtNpuDriverSentence } = require('../lib/litertNpu.js');
  const G5 = 'Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm';
  const plain = 'gemma-4-E2B-it.litertlm';
  const pixel10 = { soc: 'Tensor G5', usable: true };
  const old = { soc: 'Tensor G5', usable: false, reason: 'npu_driver_too_old', driver: '0.14.0' };
  assert.equal(liteRtNpuSocOf(G5), 'tensorg5');
  assert.equal(liteRtNpuSocOf('gemma-4-E2B-it_Google_Tensor_G5.litertlm'), 'tensorg5');
  assert.equal(liteRtNpuSocOf(plain), null);
  assert.equal(liteRtRefusal(G5, pixel10), undefined);
  for (const npu of [{ soc: 'Tensor G3', usable: true }, { soc: 'SM8650', usable: false }, undefined]) {
    assert.match(liteRtRefusal(G5, npu), /an NPU this phone can't use/);
    assert.equal(liteRtRefusal(plain, npu), undefined);
  }
  assert.match(liteRtRefusal(G5, old), /too old \(0\.14\.0, needs 0\.18\)/);
  assert.match(
    liteRtNpuDriverSentence({ soc: 'Tensor G5', usable: false, reason: 'npu_driver_unknown' }),
    /did not say/
  );
  assert.equal(liteRtNpuDriverSentence(pixel10), undefined);
  assert.equal(liteRtNpuDriverSentence({ soc: 'SM8650', usable: false, reason: 'not_tensor' }), undefined);
});
