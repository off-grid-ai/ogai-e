// The chip rules, on the phones they came from. Runs in Node against the built package (npm test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const chips = require('../lib/chips.js');

const adreno = n => ({
  backend: 'OpenCL',
  type: 'gpu',
  deviceName: 'GPUOpenCL',
  description: `QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) ${n}`
});
const cpu = { backend: 'CPU', type: 'cpu', deviceName: 'CPU' };
const htp = { backend: 'HTP', type: 'gpu', deviceName: 'HTP0' };

test('Snapdragon number from the SoC model', () => {
  assert.equal(chips.snapdragonNumber('SM8750-AC'), 8750);
  assert.equal(chips.snapdragonNumber('sm8550'), 8550);
  assert.equal(chips.snapdragonNumber('Tensor G4'), undefined);
  assert.equal(chips.snapdragonNumber(undefined), undefined);
});

test('who made the chip', () => {
  assert.equal(
    chips.socVendor({ os: 'android', socModel: 'SM8750', socManufacturer: 'QTI', hardware: 'qcom' }),
    'qualcomm'
  );
  assert.equal(
    chips.socVendor({
      os: 'android',
      socModel: 'Tensor G4',
      socManufacturer: 'Google',
      hardware: 'caiman',
      model: 'Pixel 9 Pro'
    }),
    'tensor'
  );
  assert.equal(
    chips.socVendor({ os: 'android', socModel: 'MT6989', socManufacturer: 'Mediatek', hardware: 'mt6989' }),
    'mediatek'
  );
  assert.equal(
    chips.socVendor({ os: 'android', socModel: 's5e9945', socManufacturer: 'Samsung', hardware: 's5e9945' }),
    'exynos'
  );
  assert.equal(chips.socVendor({ os: 'ios', machine: 'iPhone17,2' }), 'apple');
});

test('text on the NPU: every model from v75, checked models on v73, unchecked chips stay off', () => {
  assert.equal(chips.textNpuBlock('SM8750'), undefined); // 8 Elite, v79
  assert.equal(chips.textNpuBlock('SM8650'), undefined); // 8 Gen 3, v75
  assert.match(chips.textNpuBlock('SM8550', 'Qwen3-4B-Q4_K_M.gguf'), /not been checked yet/); // 8 Gen 2, v73
  assert.match(chips.textNpuBlock('SM8550', 'LFM3-VL-2B-Q8_0.gguf'), /not been checked yet/);
  assert.equal(chips.textNpuBlock('SM8550', 'LiquidAI/LFM3-VL-2B-Q4_K_M.gguf'), undefined);
  assert.match(chips.textNpuBlock('SM7550'), /not been checked/);
});

test('GPU: Adreno 730 answers wrong, 6xx cannot build, 830 runs', () => {
  const big = 12 * 1024 ** 3;
  assert.deepEqual(
    chips.gpuVerdict({ os: 'android', socModel: 'SM8750', hardware: 'qcom', totalMemoryBytes: big }, [
      cpu,
      adreno(830),
      htp
    ]),
    { supported: true, device: 'GPUOpenCL' }
  );
  assert.deepEqual(
    chips.gpuVerdict({ os: 'android', socModel: 'SM8450', hardware: 'qcom', totalMemoryBytes: big }, [
      cpu,
      adreno(730)
    ]),
    { supported: false, reason: 'wrong_answers' }
  );
  assert.deepEqual(
    chips.gpuVerdict({ os: 'android', socModel: 'SM7325', hardware: 'qcom', totalMemoryBytes: big }, [
      cpu,
      adreno('642L')
    ]),
    { supported: false, reason: 'driver_crash' }
  );
  assert.deepEqual(
    chips.gpuVerdict({ os: 'android', socModel: 'SM8750', hardware: 'qcom', totalMemoryBytes: 6 * 1024 ** 3 }, [
      cpu,
      adreno(830)
    ]),
    { supported: false, reason: 'not_enough_memory' }
  );
});

test('GPU off a Snapdragon: only a checked Vulkan GPU', () => {
  const pixel = {
    os: 'android',
    socModel: 'Tensor G5',
    hardware: 'frankel',
    model: 'Pixel 10',
    totalMemoryBytes: 12 * 1024 ** 3
  };
  assert.deepEqual(
    chips.gpuVerdict(pixel, [cpu, { type: 'gpu', deviceName: 'Vulkan0', description: 'PowerVR D-Series DXT-48-1536' }]),
    { supported: false, reason: 'engine_has_no_gpu' }
  );
  const s24 = { os: 'android', socModel: 's5e9945', hardware: 's5e9945', totalMemoryBytes: 8 * 1024 ** 3 };
  assert.deepEqual(
    chips.gpuVerdict(s24, [cpu, { type: 'gpu', deviceName: 'Vulkan0', description: 'Samsung Xclipse 940' }]),
    { supported: true, device: 'Vulkan0' }
  );
});

test('a load asks llama.rn for the planned chip, with the CPU named beside the NPU', () => {
  assert.deepEqual(chips.llamaLoadFor('android', 'hexagon'), { devices: ['HTP0', 'CPU'], n_gpu_layers: 99 });
  assert.deepEqual(chips.llamaLoadFor('android', 'opencl', 'GPUOpenCL'), {
    devices: ['GPUOpenCL', 'CPU'],
    n_gpu_layers: 99
  });
  assert.deepEqual(chips.llamaLoadFor('android', 'cpu'), { devices: ['CPU'], n_gpu_layers: 0 });
  assert.deepEqual(chips.llamaLoadFor('ios', 'metal'), { n_gpu_layers: 99 });
  assert.deepEqual(chips.llamaLoadFor('ios', 'cpu'), { devices: ['CPU'], n_gpu_layers: 0 });
});

test('the NPU loads in big steps only on the Snapdragon they were measured on', () => {
  const steps = arch => {
    const { batch, flashAttn } = chips.llamaDeviceRow('hexagon', arch);
    return [batch, flashAttn];
  };
  assert.deepEqual(steps(chips.hexagonArch('SM8750-AC')), [512, 'auto']);
  for (const soc of ['SM8550', 'SM8635', 'SM8650', 'SM8850', 'SM9999'])
    assert.deepEqual(steps(chips.hexagonArch(soc)), [128, 'off'], soc);
  assert.equal(chips.llamaDeviceRow('cpu', 79).batch, 512, 'another chip keeps its own row');
});

test('where a loaded context really sits', () => {
  assert.equal(chips.landedDevice('android', { gpu: true, devices: ['HTP0'] }), 'hexagon');
  assert.equal(chips.landedDevice('android', { gpu: true, devices: ['GPUOpenCL'] }), 'opencl');
  assert.equal(chips.landedDevice('android', { gpu: false, devices: ['GPUOpenCL'] }), 'cpu');
  assert.equal(chips.landedDevice('android', { gpu: false, devices: ['CPU'] }), 'cpu');
  assert.equal(chips.landedDevice('ios', { gpu: true }), 'metal');
});

test("the engine's own reason, as a sentence", () => {
  assert.equal(
    chips.engineFallbackSentence('Ran on the CPU: gemma4 opencl: this model answers wrongly on the GPU'),
    'This model answers wrongly on the GPU.'
  );
  assert.equal(chips.engineFallbackSentence(''), '');
});

test('the iPhone chip from its identifier', () => {
  assert.equal(chips.appleChip('iPhone18,2'), 'A19');
  assert.equal(chips.appleChip('iPhone17,2'), 'A18');
  assert.equal(chips.appleChip('iPhone15,4'), 'A16');
  assert.equal(chips.appleChip('iPad13,1'), undefined);
});
