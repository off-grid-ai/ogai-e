// The chip a search model runs on, through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { automaticOnnx, onnxChipsHere, onnxConfig, serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

/** `built` are the chips ort-server says it was built for, in its own names; none is an older one that doesn't say. */
async function withSearch({ built, ...options }, use) {
  const engines = fakeEngines(options);
  const program = path.join(engines.dir, 'bin', 'ort-server', 'ort-server');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, '');
  if (built) fs.writeFileSync(path.join(path.dirname(program), 'chips.json'), JSON.stringify(built));
  const server = await serve({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    chip: options.chips?.[0],
    log: () => {}
  });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('finder', { recipe: 'onnxruntime', labels: ['embeddings'], checkpoint: '/models/finder/model.onnx' });
    const embed = more => ai.run({ type: 'embed', model: 'finder', input: { input: ['hi'] }, ...more });
    const loads = () => engines.calls('/api/v1/load').map(load => load.onnxruntime_backend);
    await use({ ai, embed, loads });
  } finally {
    await server.stop();
  }
}
const ALL = ['webgpu', 'cuda', 'cpu'];

test('search runs on the NVIDIA card, and stays there', { skip: process.platform === 'win32' }, () =>
  withSearch({ built: ALL, chips: ['cuda', 'cpu'] }, async ({ embed, loads }) => {
    assert.equal((await embed()).ran_on.device, 'cuda');
    await embed();
    assert.deepEqual(loads(), ['cuda']);
  })
);

test('a card that will not take the model is left after one try, and the reply says why', () =>
  withSearch({ built: ALL, chips: ['cuda', 'cpu'], refuse: { cuda: 'no room' } }, async ({ embed, loads }) => {
    const { ran_on } = await embed();
    assert.equal(ran_on.device, 'cpu');
    assert.equal(ran_on.fallback_from[0].device, 'cuda');
    await embed();
    assert.deepEqual(loads(), ['cuda', 'cpu']);
  }));

test('WebGPU runs only when it is asked for', { skip: process.platform === 'win32' }, () =>
  withSearch({ built: ['webgpu', 'cpu'], chips: ['vulkan', 'cpu'] }, async ({ embed, loads }) => {
    assert.equal((await embed()).ran_on.device, 'cpu');
    assert.equal((await embed({ device: 'webgpu' })).ran_on.device, 'webgpu');
    // A request that names none leaves the model where it is.
    assert.equal((await embed()).ran_on.device, 'webgpu');
    assert.equal((await embed({ provider: { prefer_devices: ['cpu'] } })).ran_on.device, 'cpu');
    assert.deepEqual(loads(), ['cpu', 'webgpu', 'cpu']);
  })
);

test('a preferred chip that fails moves to the next one', () =>
  withSearch({ built: ['webgpu', 'cpu'], refuse: { webgpu: 'lost' } }, async ({ ai, embed, loads }) => {
    const prefer = { provider: { prefer_devices: ['webgpu'] } };
    assert.equal((await embed(prefer)).ran_on.device, 'cpu');
    // It isn't tried again for each search, and every reply still says why it is not there.
    assert.equal((await embed(prefer)).ran_on.fallback_from[0].device, 'webgpu');
    assert.deepEqual(loads(), ['webgpu', 'cpu']);
    await assert.rejects(embed({ device: 'webgpu' }));
    // Freeing the model gives the chip another chance.
    await ai.unload('finder');
    await embed(prefer);
    assert.deepEqual(loads().slice(3), ['webgpu', 'cpu']);
  }));

test('loading by hand takes the same way', () =>
  withSearch({ built: ALL, chips: ['cuda', 'cpu'], refuse: { cuda: 'no room' } }, async ({ ai }) => {
    const loaded = await ai.load('finder');
    assert.equal(loaded.device, 'cpu');
    assert.equal(loaded.fallback_from[0].device, 'cuda');
    assert.equal((await ai.load('finder', { device: 'webgpu' })).device, 'webgpu');
  }));

test('an engine that names no chips runs on the processor', () =>
  withSearch({ chips: ['cuda', 'cpu'] }, async ({ embed }) => {
    assert.equal((await embed()).ran_on.device, 'cpu');
  }));

test('an app is told of the NVIDIA card only where NVIDIA’s libraries are', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-chips-'));
  const put = file => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify(['cuda', 'webgpu', 'cpu']));
  };
  assert.deepEqual(onnxChipsHere(dir), ['cpu'], 'no engine says what it can do');
  put('bin/ort-server/chips.json');
  assert.deepEqual(onnxChipsHere(dir), ['webgpu', 'cpu']);
  put('pack/libcublasLt.so.13');
  assert.deepEqual(onnxChipsHere(dir, path.join(dir, 'pack'), 'linux'), ['cuda', 'webgpu', 'cpu']);
  put('bin/onnx-cuda/libcublasLt.so.13');
  assert.deepEqual(onnxChipsHere(dir, undefined, 'linux'), ['cuda', 'webgpu', 'cpu']);
});

test('on Windows, search is offered the NVIDIA card only with ONNX Runtime’s CUDA build', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-chips-'));
  const put = (file, text = '') => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const program = path.join(dir, 'bin', 'ort-server', 'ort-server.exe');
  const cudaBuild = folder => ['onnxruntime.dll', 'onnxruntime_providers_cuda.dll'].forEach(n => put(`${folder}/${n}`));
  const config = searched => onnxConfig(program, [], searched, 'win32');
  put('bin/ort-server/chips.json', JSON.stringify(['cuda', 'webgpu', 'cpu']));
  // Beside ort-server is the ordinary build. This pack has NVIDIA's libraries for chat and pictures only.
  put('bin/ort-server/onnxruntime.dll');
  put('bin/cuda-runtime/cublasLt64_12.dll');
  assert.deepEqual(onnxChipsHere(dir, undefined, 'win32'), ['webgpu', 'cpu']);
  assert.deepEqual(Object.keys(config([path.join(dir, 'bin', 'cuda-runtime')])), ['backend', 'webgpu_bin', 'cpu_bin']);
  // Downloaded earlier, and kept outside these engines.
  cudaBuild('older/onnx-cuda');
  const older = path.join(dir, 'older', 'onnx-cuda');
  assert.deepEqual(onnxChipsHere(dir, older, 'win32'), ['cuda', 'webgpu', 'cpu']);
  assert.equal(config([older]).cuda_bin, program);
  cudaBuild('bin/onnx-cuda');
  assert.deepEqual(onnxChipsHere(dir, undefined, 'win32'), ['cuda', 'webgpu', 'cpu']);
  assert.equal(config([]).cuda_bin, program);
});

test('on Windows, search takes WebGPU before the processor and re-ranking does not', () => {
  const chips = ['cpu', 'webgpu', 'cuda'];
  assert.deepEqual(automaticOnnx(chips, 'embed', 'win32'), ['cuda', 'webgpu', 'cpu']);
  assert.deepEqual(automaticOnnx(chips, 'rerank', 'win32'), ['cuda', 'cpu']);
  assert.deepEqual(automaticOnnx(chips, 'embed', 'linux'), ['cuda', 'cpu']);
});
