import assert from 'node:assert/strict';
import test from 'node:test';

import {
  backendChoicesFor,
  backendLadder,
  backendReasonText,
  compareDriverVersions,
  nvidiaDriverMeets
} from '../dist/index.mjs';

const facts = (overrides = {}) => ({
  platform: 'linux',
  arch: 'x64',
  engines: {},
  nvidiaDriver: null,
  pack: { offered: false, installed: false },
  onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
  demoted: {},
  ...overrides
});
const engine = (id, backend, usable = true, reason) => ({ id, backend, usable, ...(reason ? { reason } : {}) });
const steps = ladder => ladder.map(step => `${step.engine}:${step.cpuOnly ? 'cpu-only' : 'gpu'}`);

test('a CUDA machine tries CUDA, then Vulkan, then exactly one CPU step', () => {
  const llm = [engine('llama-cuda', 'cuda'), engine('llama', 'vulkan'), engine('llama-cpu', 'cpu')];
  assert.deepEqual(steps(backendLadder('llm', 'auto', facts({ engines: { llm } }))), [
    'llama-cuda:gpu',
    'llama:gpu',
    'llama-cpu:cpu-only'
  ]);
});

test('CPU means CPU only, even when only a GPU build exists (macOS)', () => {
  const llm = [engine('llama', 'metal'), engine('legacy', 'metal')];
  const mac = facts({ platform: 'darwin', arch: 'arm64', engines: { llm } });
  assert.deepEqual(steps(backendLadder('llm', 'cpu', mac)), ['llama:cpu-only']);
  assert.deepEqual(steps(backendLadder('llm', 'auto', mac)), ['llama:gpu', 'legacy:gpu', 'llama:cpu-only']);
});

test('an engine without a usable device or demoted after faults is skipped', () => {
  const image = [
    engine('sd-cuda', 'cuda', false, { code: 'no-device' }),
    engine('sd', 'vulkan'),
    engine('sd-cpu', 'cpu')
  ];
  assert.deepEqual(steps(backendLadder('image', 'auto', facts({ engines: { image } }))), ['sd:gpu', 'sd-cpu:cpu-only']);
  const demoted = facts({ engines: { image: image.slice(1) }, demoted: { image: ['vulkan'] } });
  assert.deepEqual(steps(backendLadder('image', 'auto', demoted)), ['sd-cpu:cpu-only']);
});

test('a chosen backend goes first and the rest of the ladder stays behind it', () => {
  const llm = [engine('llama-cuda', 'cuda'), engine('llama', 'vulkan'), engine('llama-cpu', 'cpu')];
  assert.deepEqual(steps(backendLadder('llm', 'vulkan', facts({ engines: { llm } }))), [
    'llama:gpu',
    'llama-cuda:gpu',
    'llama-cpu:cpu-only'
  ]);
});

test('no engine on disk gives an empty ladder, never a missing value', () => {
  assert.deepEqual(backendLadder('stt', 'auto', facts()), []);
});

test('CUDA choices say why they cannot run', () => {
  const llm = [engine('llama', 'vulkan'), engine('llama-cpu', 'cpu')];
  const needsPack = backendChoicesFor(
    'llm',
    facts({ engines: { llm }, nvidiaDriver: '560.35', pack: { offered: true, installed: false } })
  );
  assert.deepEqual(
    needsPack.find(choice => choice.value === 'cuda'),
    {
      value: 'cuda',
      available: false,
      reason: { code: 'needs-pack' }
    }
  );
  const oldDriver = backendChoicesFor(
    'llm',
    facts({ engines: { llm }, nvidiaDriver: '510.47.03', pack: { offered: true, installed: false } })
  );
  const cuda = oldDriver.find(choice => choice.value === 'cuda');
  assert.equal(cuda.available, false);
  assert.equal(backendReasonText(cuda.reason), 'Needs NVIDIA driver 525.60.13 or newer (you have 510.47.03)');
  // No NVIDIA GPU: CUDA is not offered at all.
  assert.equal(
    backendChoicesFor('llm', facts({ engines: { llm } })).some(choice => choice.value === 'cuda'),
    false
  );
});

test('an Intel Mac offers the processor for voice and search, not Metal or WebGPU', () => {
  const intel = facts({ platform: 'darwin', arch: 'x64' });
  for (const modality of ['tts', 'embeddings']) {
    assert.deepEqual(
      backendChoicesFor(modality, intel).map(choice => choice.value),
      ['auto', 'cpu']
    );
  }
});

test('search embeddings on macOS never use Core ML; voice may', () => {
  const mac = facts({ platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(
    backendLadder('embeddings', 'auto', mac).map(step => step.engine),
    ['cpu']
  );
  assert.deepEqual(
    backendLadder('embeddings', 'metal', mac).map(step => step.engine),
    ['cpu']
  );
  assert.equal(
    backendChoicesFor('embeddings', mac).some(choice => choice.value === 'metal'),
    false
  );
  assert.deepEqual(
    backendLadder('tts', 'auto', mac).map(step => step.engine),
    ['coreml', 'cpu']
  );
});

test('ONNX CUDA runs only where the policy says it is usable', () => {
  const windows = facts({ platform: 'win32' });
  assert.deepEqual(
    backendLadder('embeddings', 'auto', windows).map(step => step.engine),
    ['dml', 'webgpu', 'cpu']
  );
  const verified = facts({ platform: 'win32', onnxCuda: { usable: true } });
  assert.deepEqual(
    backendLadder('embeddings', 'auto', verified).map(step => step.engine),
    ['cuda', 'dml', 'webgpu', 'cpu']
  );
  const linux = facts({ onnxCuda: { usable: true } });
  assert.deepEqual(
    backendLadder('embeddings', 'auto', linux).map(step => step.engine),
    ['cuda', 'cpu']
  );
});

test('driver versions compare by number, and an unknown driver is not a known one', () => {
  assert.equal(compareDriverVersions('580.65.06', '580.9'), 1);
  assert.equal(nvidiaDriverMeets('528.33', '528.33'), true);
  assert.equal(nvidiaDriverMeets('527.99', '528.33'), false);
  assert.equal(nvidiaDriverMeets(null, '528.33'), false);
});

test('Intel NPU: the Arc GPU leads by default, the NPU leads when chosen, and an old driver says whose', () => {
  const npuReason = { code: 'driver-too-old', have: '32.0.100.4023', need: '32.0.100.5540', driver: 'Intel NPU' };
  const llm = [engine('llama-openvino', 'intel-npu'), engine('llama', 'vulkan'), engine('llama-cpu', 'cpu')];
  const lunarLake = facts({ platform: 'win32', engines: { llm } });
  assert.deepEqual(steps(backendLadder('llm', 'auto', lunarLake)), [
    'llama:gpu',
    'llama-openvino:gpu',
    'llama-cpu:cpu-only'
  ]);
  assert.deepEqual(steps(backendLadder('llm', 'intel-npu', lunarLake)), [
    'llama-openvino:gpu',
    'llama:gpu',
    'llama-cpu:cpu-only'
  ]);

  const oldDriver = facts({
    platform: 'win32',
    engines: { llm: [engine('llama-openvino', 'intel-npu', false, npuReason), ...llm.slice(1)] }
  });
  assert.deepEqual(steps(backendLadder('llm', 'intel-npu', oldDriver)), ['llama:gpu', 'llama-cpu:cpu-only']);
  assert.deepEqual(
    backendChoicesFor('llm', oldDriver).find(choice => choice.value === 'intel-npu'),
    {
      value: 'intel-npu',
      available: false,
      reason: npuReason
    }
  );
  assert.equal(backendReasonText(npuReason), 'Needs Intel NPU driver 32.0.100.5540 or newer (you have 32.0.100.4023)');
});

test('Windows arm64 Hexagon NPU: search runs there only when chosen, then DirectML, and a build without it says why', () => {
  const arm = facts({ platform: 'win32', arch: 'arm64', onnxQnn: { usable: true } });
  assert.deepEqual(
    backendLadder('embeddings', 'auto', arm).map(step => step.engine),
    ['dml', 'webgpu', 'cpu']
  );
  assert.deepEqual(
    backendLadder('embeddings', 'hexagon', arm).map(step => step.engine),
    ['qnn', 'dml', 'cpu']
  );
  assert.deepEqual(
    backendLadder('tts', 'hexagon', arm).map(step => step.engine),
    ['dml', 'webgpu', 'cpu']
  );
  assert.deepEqual(
    backendChoicesFor('embeddings', arm).find(choice => choice.value === 'hexagon'),
    { value: 'hexagon', available: true }
  );

  const reason = { code: 'not-installed' };
  const without = facts({ platform: 'win32', arch: 'arm64', onnxQnn: { usable: false, reason } });
  assert.deepEqual(
    backendLadder('embeddings', 'hexagon', without).map(step => step.engine),
    ['dml', 'webgpu', 'cpu']
  );
  assert.deepEqual(
    backendChoicesFor('embeddings', without).find(choice => choice.value === 'hexagon'),
    { value: 'hexagon', available: false, reason }
  );
  // A machine with no QNN build at all (x64) shows no Snapdragon choice.
  assert.equal(
    backendChoicesFor('embeddings', facts({ platform: 'win32' })).some(choice => choice.value === 'hexagon'),
    false
  );
});

test('a chip the ONNX engine was not built for is not offered, and the ladder leaves it out', () => {
  const onnxChips = ['cuda', 'cpu'];
  const linux = facts({ onnxCuda: { usable: true }, onnxChips });
  const webgpu = backendChoicesFor('embeddings', linux).find(choice => choice.value === 'webgpu');
  assert.deepEqual(webgpu, { value: 'webgpu', available: false, reason: { code: 'not-installed' } });
  assert.deepEqual(
    backendLadder('embeddings', 'webgpu', linux).map(step => step.engine),
    ['cpu']
  );
  const windows = facts({ platform: 'win32', onnxChips: ['directml', 'cpu'] });
  assert.deepEqual(
    backendLadder('tts', 'auto', windows).map(step => step.engine),
    ['dml', 'cpu']
  );
});
