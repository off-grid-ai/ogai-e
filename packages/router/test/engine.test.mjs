import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planRoute,
  runRoute,
  EngineStepError,
  EngineRouteError,
  ENGINE_RANKING_SEED,
  desktopEngines,
  phoneEngines,
  lemonadeEngines,
  hostedEngine,
  lemonadeRecipeLeads,
  mergeHosts,
  apiFirst,
  ownEnginesFirst,
  engineRanOn,
  processorShare,
  phoneReportedDevice,
  reportedDevice,
  unsizedModel,
  readChipFamily,
  missedChip,
  missedEngine
} from '../dist/index.mjs';

const GB = 1e9;
const qwen = {
  id: 'qwen3.5-9b',
  types: ['chat'],
  files: [
    { format: 'gguf', bytes: 5.6 * GB, bits: 4.5 },
    { format: 'mlx', bytes: 5.2 * GB, bits: 4 }
  ]
};
const llama = {
  runtime: 'llama.cpp',
  types: ['chat', 'embed', 'rerank'],
  formats: ['gguf', 'gguf-nvq2'],
  devices: ['cuda', 'metal', 'vulkan', 'cpu']
};
const mlx = { runtime: 'mlx', types: ['chat', 'image', 'stt', 'tts'], formats: ['mlx'], devices: ['metal'] };
const litert = {
  runtime: 'litert-lm',
  types: ['chat'],
  formats: ['litertlm'],
  devices: ['tensor-tpu', 'opencl', 'cpu']
};
const linuxBox = {
  deviceClass: 'nvidia-pc',
  devices: [
    { device: 'cuda', usable: true, memoryBytes: 55 * GB },
    { device: 'vulkan', usable: true },
    { device: 'cpu', usable: true }
  ]
};
const mac = {
  deviceClass: 'mac-apple-silicon',
  devices: [
    { device: 'metal', usable: true, memoryBytes: 18 * GB },
    { device: 'cpu', usable: true }
  ]
};
const chat = (extra = {}) => ({
  type: 'chat',
  model: qwen.id,
  input: { messages: [{ role: 'user', content: 'hi' }] },
  ...extra
});
const pairs = plan => plan.steps.map(s => `${s.runtime}/${s.device}`);

test('Linux box with no ranked cell: accelerators first, CPU last', () => {
  const plan = planRoute(chat(), {
    model: qwen,
    capabilities: [llama, mlx],
    inventory: linuxBox,
    ranking: ENGINE_RANKING_SEED
  });
  assert.deepEqual(pairs(plan), ['llama.cpp/cuda', 'llama.cpp/vulkan', 'llama.cpp/cpu']);
  assert.ok(plan.rejected.some(r => r.runtime === 'llama.cpp' && r.device === 'metal' && r.code === 'device-absent'));
  assert.ok(plan.rejected.some(r => r.runtime === 'mlx' && r.code === 'device-absent'));
});

test('Mac: MLX wins chat on the cited ranking, llama.cpp Metal next', () => {
  const plan = planRoute(chat(), {
    model: qwen,
    capabilities: [llama, mlx],
    inventory: mac,
    ranking: ENGINE_RANKING_SEED
  });
  assert.deepEqual(pairs(plan).slice(0, 2), ['mlx/metal', 'llama.cpp/metal']);
  assert.match(plan.steps[0].source, /\bA1\b/);
});

test('pinning an engine turns fallbacks off and says why the rest were left out', () => {
  const plan = planRoute(chat({ engine: 'llama.cpp', device: 'metal' }), {
    model: qwen,
    capabilities: [llama, mlx],
    inventory: mac,
    ranking: ENGINE_RANKING_SEED
  });
  assert.deepEqual(pairs(plan), ['llama.cpp/metal']);
  assert.equal(plan.allowFallbacks, false);
  assert.ok(plan.rejected.some(r => r.runtime === 'mlx' && r.code === 'not-pinned'));
});

test('provider.order and sort=memory reorder the candidates', () => {
  const ordered = planRoute(chat({ provider: { order: ['llama.cpp'] } }), {
    model: qwen,
    capabilities: [llama, mlx],
    inventory: mac,
    ranking: ENGINE_RANKING_SEED
  });
  assert.equal(pairs(ordered)[0], 'llama.cpp/metal');
  const small = planRoute(chat({ provider: { sort: 'memory' } }), {
    model: qwen,
    capabilities: [llama, mlx],
    inventory: mac
  });
  assert.equal(small.steps[0].format, 'mlx');
});

test('a model bigger than the device is rejected with the sizes', () => {
  const big = { ...qwen, files: [{ format: 'gguf', bytes: 70 * GB }] };
  const plan = planRoute(chat(), { model: big, capabilities: [llama], inventory: linuxBox });
  assert.deepEqual(pairs(plan), ['llama.cpp/vulkan', 'llama.cpp/cpu']);
  assert.ok(plan.rejected.some(r => r.device === 'cuda' && r.code === 'too-big'));
});

test('Tensor TPU on an emulator: TPU reported unusable, the fallback is named, never silent', async () => {
  const gemma = { id: 'gemma-4-e2b', types: ['chat'], files: [{ format: 'litertlm', bytes: 1.5 * GB }] };
  const emulator = {
    deviceClass: 'pixel-tensor',
    devices: [
      { device: 'tensor-tpu', usable: false, reason: 'no TPU on an emulator' },
      { device: 'opencl', usable: true },
      { device: 'cpu', usable: true }
    ]
  };
  const plan = planRoute(chat({ model: gemma.id }), { model: gemma, capabilities: [litert], inventory: emulator });
  assert.ok(
    plan.rejected.some(
      r => r.device === 'tensor-tpu' && r.code === 'device-unusable' && r.detail === 'no TPU on an emulator'
    )
  );
  // Measured on Tensor (OVERNIGHT L935): the CPU leads chat. When it fails, the GPU runs it and says why.
  const { meta } = await runRoute(plan, async step => {
    if (step.device === 'cpu') throw new EngineStepError('CPU backend refused the model');
    return 'ok';
  });
  assert.equal(meta.engine, 'litert-lm');
  assert.equal(meta.device, 'opencl');
  assert.deepEqual(meta.fallback_from, [
    { engine: 'litert-lm', device: 'cpu', reason: 'CPU backend refused the model' }
  ]);
});

test('no fallback once output has started', async () => {
  const plan = planRoute(chat(), { model: qwen, capabilities: [llama], inventory: linuxBox });
  await assert.rejects(
    runRoute(plan, async () => {
      throw new EngineStepError('stream cut', true);
    }),
    /stream cut/
  );
});

test('an unknown error is not treated as safe to fall back from', async () => {
  const plan = planRoute(chat(), { model: qwen, capabilities: [llama], inventory: linuxBox });
  let calls = 0;
  await assert.rejects(
    runRoute(plan, async () => {
      calls++;
      throw new Error('socket closed');
    }),
    /socket closed/
  );
  assert.equal(calls, 1);
});

test('every candidate failing reports what was tried and what was left out', async () => {
  const plan = planRoute(chat(), { model: qwen, capabilities: [llama, mlx], inventory: linuxBox });
  const error = await runRoute(plan, async step => {
    throw new EngineStepError(`${step.device} down`);
  }).catch(e => e);
  assert.ok(error instanceof EngineRouteError);
  assert.equal(error.tried.length, 3);
  assert.ok(error.rejected.length > 0);
});

test('prefer_devices puts a device first and keeps the rest as fallbacks', () => {
  const plan = planRoute(chat({ provider: { prefer_devices: ['cpu'] } }), {
    model: qwen,
    capabilities: [llama],
    inventory: linuxBox
  });
  assert.equal(plan.steps[0].device, 'cpu');
  assert.ok(plan.steps.length > 1);
  assert.equal(plan.allowFallbacks, true);
});

test('ran-on matches the plan when the host reports the planned device', () => {
  const ranOn = engineRanOn({ runtime: 'llama.cpp', device: 'cuda' }, 'CUDA');
  assert.deepEqual(
    { runtime: ranOn.runtime, device: ranOn.device, moved: ranOn.fallback_from.length },
    { runtime: 'llama.cpp', device: 'cuda', moved: 0 }
  );
});

test('ran-on names the move when another engine took the work (voice: ONNX planned, ExecuTorch ran)', () => {
  const ranOn = engineRanOn({ runtime: 'onnxruntime', device: 'cpu' }, 'CPU (ExecuTorch)', undefined, 'executorch');
  assert.equal(ranOn.runtime, 'executorch');
  assert.equal(ranOn.fallback_from.length, 1);
  assert.equal(ranOn.fallback_from[0].runtime, 'onnxruntime');
});

test('ran-on names an earlier engine that failed, even when the next one ran on the same chip', () => {
  const ranOn = engineRanOn(
    { runtime: 'llama.cpp', device: 'cuda' },
    'CUDA',
    undefined,
    undefined,
    'It did not start.'
  );
  assert.deepEqual(ranOn.fallback_from, [{ runtime: 'llama.cpp', device: 'cuda', reason: 'It did not start.' }]);
});

test('ran-on with no reported device says unknown and claims no move', () => {
  assert.equal(
    engineRanOn({ runtime: 'llama.cpp', device: 'cpu' }, 'CPU', undefined, undefined, undefined, 'ogai-vulkan-1').build,
    'ogai-vulkan-1'
  );
  const ranOn = engineRanOn({ runtime: 'sd.cpp', device: 'vulkan' }, undefined);
  assert.equal(ranOn.device, 'unknown');
  assert.deepEqual(ranOn.fallback_from, []);
});

test('processor share: the steps a chip handed back during one reply, never the steps before it', () => {
  const devices = (gpu, cpu, accel) => [
    { deviceName: 'GPUOpenCL', type: 'gpu', ops: gpu },
    { deviceName: 'CPU', type: 'cpu', ops: cpu },
    { deviceName: 'BLAS', type: 'accel', ops: accel }
  ];
  assert.equal(processorShare(devices(100, 900, 0), devices(175, 920, 5)), 0.25);
  assert.equal(processorShare(devices(100, 900, 0), devices(200, 900, 0)), 0);
  assert.equal(processorShare(devices(100, 900, 0), devices(100, 900, 0)), undefined);
});

test('processor share says nothing for an engine that does not count steps', () => {
  const devices = [
    { deviceName: 'GPUOpenCL', type: 'gpu' },
    { deviceName: 'CPU', type: 'cpu' }
  ];
  assert.equal(processorShare(devices, devices), undefined);
  assert.equal(processorShare([], [{ deviceName: 'CPU', type: 'cpu', ops: 5 }]), undefined);
});

test("phone engine words map to this phone's chip", () => {
  const pixel = { os: 'android', vendor: 'tensor' };
  const iphone = { os: 'ios', vendor: 'apple' };
  const snapdragon = { os: 'android', vendor: 'qualcomm' };
  assert.equal(phoneReportedDevice(pixel, 'NPU'), 'tensor-tpu');
  assert.equal(phoneReportedDevice(pixel, 'gpu'), 'opencl');
  assert.equal(phoneReportedDevice(iphone, 'gpu'), 'metal');
  assert.equal(phoneReportedDevice(iphone, 'npu'), 'ane');
  assert.equal(phoneReportedDevice(snapdragon, 'npu'), 'hexagon');
  assert.equal(phoneReportedDevice(snapdragon, 'HTP'), 'hexagon');
});

test('desktop hosts keep unusable engines with their reason, never drop them', () => {
  const engines = desktopEngines({
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: true, installed: false },
    onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
    demoted: {},
    engines: {
      llm: [
        { id: 'llama', backend: 'cuda', usable: true },
        { id: 'llama', backend: 'vulkan', usable: true },
        { id: 'llama', backend: 'cpu', usable: true }
      ]
    }
  });
  const kinds = engines.inventory.devices.map(d => d.device);
  assert.ok(kinds.includes('cuda') && kinds.includes('cpu'));
  assert.ok(
    engines.unavailable.some(u => u.runtime === 'onnxruntime' && u.device === 'cuda'),
    'ONNX CUDA kept, marked unusable'
  );
  assert.ok(
    engines.unavailable.every(u => u.reason),
    'every unusable pair carries its reason'
  );
});

test("a phone chat plan starts on the person's backend setting", () => {
  const facts = { os: 'android', vendor: 'qualcomm', hexagon: true, opencl: true };
  const plan = planRoute(
    {
      type: 'chat',
      model: '',
      engine: 'llama.cpp',
      input: {},
      provider: { allow_fallbacks: true, prefer_devices: ['opencl'] }
    },
    { ...phoneEngines(facts), model: unsizedModel('chat', '', 'gguf') }
  );
  assert.equal(plan.steps[0]?.device, 'opencl');
  assert.ok(
    plan.steps.some(s => s.device === 'cpu'),
    'CPU stays as the named fallback'
  );
});

test('a Pixel whose Tensor NPU passed its checks offers it to LiteRT, and a reply there reports no move', () => {
  const litertChat = facts =>
    planRoute(
      {
        type: 'chat',
        model: '',
        engine: 'litert-lm',
        input: {},
        provider: { allow_fallbacks: true, prefer_devices: ['tensor-tpu'] }
      },
      { ...phoneEngines(facts), model: unsizedModel('chat', '', 'litertlm') }
    );
  const pixel = { os: 'android', vendor: 'tensor', hexagon: false, opencl: false };
  const ready = litertChat({ ...pixel, tensorTpu: true });
  assert.equal(ready.steps[0]?.device, 'tensor-tpu');
  const ranOn = engineRanOn(ready.steps[0], 'npu', phoneReportedDevice(pixel, 'npu'));
  assert.deepEqual({ device: ranOn.device, moved: ranOn.fallback_from.length }, { device: 'tensor-tpu', moved: 0 });
  // Not known to work (no dispatch library, Android too old, or a load crashed): never planned.
  const unknown = litertChat(pixel);
  assert.ok(!unknown.steps.some(s => s.device === 'tensor-tpu'));
  const old = litertChat({ ...pixel, tensorTpu: false, tensorTpuBlocked: 'The NPU driver is too old.' });
  assert.ok(!old.steps.some(s => s.device === 'tensor-tpu'));
  const npu = phoneEngines({ ...pixel, tensorTpuBlocked: 'The NPU driver is too old.' }).unavailable.find(
    row => row.device === 'tensor-tpu'
  );
  assert.deepEqual(npu?.reason, { code: 'driver-too-old', detail: 'The NPU driver is too old.' });
});

test('a build name with an unknown device is not reported as that device', () => {
  const ranOn = engineRanOn({ runtime: 'sd.cpp', device: 'vulkan' }, 'SD runtime (Vulkan build; device unknown)');
  assert.equal(ranOn.device, 'unknown');
});

test('/v1/engines lists the ONNX devices the ladder would use: Core ML voice on a Mac, never Core ML embeddings', () => {
  const mac = {
    platform: 'darwin',
    arch: 'arm64',
    nvidiaDriver: null,
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false },
    demoted: {},
    engines: { llm: [{ id: 'llama', backend: 'metal', usable: true }] }
  };
  const voice = desktopEngines(mac).capabilities.find(c => c.runtime === 'onnxruntime' && c.types.includes('tts'));
  assert.deepEqual([...voice.devices].sort(), ['ane', 'cpu']);
  const embed = planRoute(
    { type: 'embed', model: '', input: {} },
    { ...desktopEngines(mac), model: unsizedModel('embed', '', 'onnx') }
  );
  assert.deepEqual(
    embed.steps.map(s => s.device),
    ['cpu'],
    'embeddings stay on the CPU on a Mac'
  );
});

test("Lemonade is a second host: its installed backends are usable, the rest kept with Lemonade's own reason", () => {
  const info = {
    recipes: {
      llamacpp: { backends: { cuda: { state: 'installed' }, cpu: { state: 'installed' } } },
      whispercpp: { backends: { cpu: { state: 'unsupported', message: 'Automatic backend install is disabled.' } } }
    }
  };
  const box = {
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false },
    demoted: {},
    engines: {
      llm: [
        { id: 'llama', backend: 'cuda', usable: true },
        { id: 'llama', backend: 'cpu', usable: true }
      ]
    }
  };
  const hosts = mergeHosts(desktopEngines(box), lemonadeEngines(info));
  const ctx = { ...hosts, model: unsizedModel('chat', 'lfm3', 'gguf') };
  assert.deepEqual(
    planRoute({ type: 'chat', model: 'lfm3', input: {} }, ctx).steps[0],
    { runtime: 'llama.cpp', device: 'cuda', format: 'gguf', bytes: 0, rank: 1, source: 'L2 BENCH-vllm-rtxpro6000' },
    'our own engine stays first'
  );
  const pinned = planRoute({ type: 'chat', model: 'lfm3', engine: 'lemonade', input: {} }, ctx);
  assert.deepEqual(
    pinned.steps.map(s => `${s.runtime}/${s.device}`),
    ['lemonade/cuda'],
    'a pin runs on Lemonade, never elsewhere'
  );
  assert.ok(pinned.rejected.some(r => r.runtime === 'lemonade' && r.device === 'cpu' && r.code === 'fallbacks-off'));
  assert.ok(
    hosts.unavailable.some(
      u =>
        u.runtime === 'lemonade' && u.device === 'cpu' && u.reason.detail === 'Automatic backend install is disabled.'
    )
  );
});

test('an unpinned image stays on our sd.cpp (Vulkan) even when Lemonade offers CUDA', () => {
  const box = {
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false },
    demoted: {},
    engines: { image: [{ id: 'sd', backend: 'vulkan', usable: true }] }
  };
  const own = desktopEngines(box);
  const hosts = mergeHosts(
    own,
    lemonadeEngines({ recipes: { 'sd-cpp': { backends: { cuda: { state: 'installed' } } } } })
  );
  const req = ownEnginesFirst({ type: 'image', model: 'dreamshaper', input: {} }, own);
  const plan = planRoute(req, { ...hosts, model: unsizedModel('image', 'dreamshaper', 'gguf') });
  assert.deepEqual(
    plan.steps.map(s => `${s.runtime}/${s.device}`),
    ['sd.cpp/vulkan', 'lemonade/cuda'],
    'Lemonade is the named fallback, after ours'
  );
  const pinned = ownEnginesFirst({ type: 'image', model: 'd', engine: 'lemonade', input: {} }, own);
  assert.equal(pinned.provider, undefined, 'a pin is left as asked');
});

test('our own API leads where it is measured as good, and our engines stay its fallback', () => {
  const box = {
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false },
    demoted: {},
    engines: {
      image: [{ id: 'sd', backend: 'vulkan', usable: true }],
      stt: [{ id: 'whisper', backend: 'vulkan', usable: true }]
    }
  };
  const own = desktopEngines(box);
  const on = device =>
    lemonadeEngines({
      recipes: Object.fromEntries(
        ['sd-cpp', 'whispercpp'].map(r => [r, { backends: { [device]: { state: 'installed' } } }])
      )
    });
  const steps = (type, device, extra = {}) => {
    const api = on(device);
    const req = ownEnginesFirst({ type, model: 'dreamshaper', input: {}, ...extra }, own, api);
    return planRoute(req, {
      ...mergeHosts(own, api),
      model: unsizedModel(type, 'dreamshaper', type === 'stt' ? 'ggml' : 'gguf')
    }).steps.map(s => `${s.runtime}/${s.device}`);
  };
  assert.deepEqual(steps('stt', 'cuda'), ['lemonade/cuda', 'whisper.cpp/vulkan']);
  assert.deepEqual(steps('stt', 'vulkan'), ['lemonade/vulkan', 'whisper.cpp/vulkan']);
  assert.equal(steps('stt', 'cpu')[0], 'lemonade/cpu', 'dictation with no graphics card');
  assert.deepEqual(
    ['embed', 'tts'].map(type => apiFirst(type, 'cpu')),
    [true, true],
    'search and voice with no graphics card'
  );
  assert.deepEqual(
    ['embed', 'rerank', 'stt', 'tts'].map(type => apiFirst(type, 'metal')),
    [true, true, true, false],
    'a Mac keeps voice off its busy chip'
  );
  assert.deepEqual(
    ['embed', 'rerank', 'tts'].map(type => apiFirst(type, 'vulkan')),
    [true, true, false],
    'voice is slower than ours on Vulkan'
  );
  assert.equal(steps('stt', 'cuda', { model: '' })[0], 'whisper.cpp/vulkan', 'no named model: the app picks its own');
  assert.equal(
    steps('stt', 'cuda', { provider: { prefer_devices: ['vulkan'] } })[0],
    'whisper.cpp/vulkan',
    "the person's device wins"
  );
  assert.equal(
    steps('image', 'cuda')[0],
    'sd.cpp/vulkan',
    "pictures stay with the app's launcher, which runs the same core"
  );
});

test('Lemonade offers every type its engines serve: search and voice with chat, video with images', () => {
  const hosts = lemonadeEngines({
    recipes: Object.fromEntries(
      ['llamacpp', 'sd-cpp', 'whispercpp'].map(r => [r, { backends: { vulkan: { state: 'installed' } } }])
    )
  });
  for (const type of ['chat', 'embed', 'rerank', 'label', 'tts', 'image', 'video', 'stt']) {
    const format = type === 'stt' ? 'ggml' : 'gguf';
    const plan = planRoute(
      { type, model: 'm', engine: 'lemonade', input: {} },
      { ...hosts, model: unsizedModel(type, 'm', format) }
    );
    assert.deepEqual(
      plan.steps.map(s => `${s.runtime}/${s.device}`),
      ['lemonade/vulkan'],
      type
    );
  }
});

test('engine "mlx" picks the MLX that Lemonade serves, and names MLX as the engine', () => {
  const info = { 'OS Version': 'macOS 26.5', recipes: { mlx: { backends: { metal: { state: 'installed' } } } } };
  const model = { id: 'q', types: ['chat'], files: [{ format: 'mlx', bytes: 0 }] };
  const plan = planRoute(
    { type: 'chat', model: 'q', engine: 'mlx', input: {} },
    { ...lemonadeEngines(info, 'mlx'), model }
  );
  assert.deepEqual(
    plan.steps.map(s => [s.runtime, s.device]),
    [['lemonade', 'metal']]
  );
  assert.equal(hostedEngine(plan.steps[0]), 'mlx');
  assert.equal(hostedEngine({ runtime: 'llama.cpp', format: 'gguf' }), 'llama.cpp');
});

test('engine "anemll" on device "ane" picks the ANEMLL that Lemonade serves, and names ANEMLL as the engine', () => {
  const info = { 'OS Version': 'macOS 26.5', recipes: { anemll: { backends: { ane: { state: 'installed' } } } } };
  const model = { id: 'qwen3-0.6b-anemll', types: ['chat'], files: [{ format: 'mlpackage', bytes: 0 }] };
  const plan = planRoute(
    { type: 'chat', model: model.id, engine: 'anemll', device: 'ane', input: {} },
    { ...lemonadeEngines(info, 'anemll'), model }
  );
  assert.deepEqual(
    plan.steps.map(s => [s.runtime, s.device]),
    [['lemonade', 'ane']]
  );
  assert.equal(hostedEngine(plan.steps[0]), 'anemll');
  // Core ML pictures run on our own coreml runtime: that runtime is the engine.
  assert.equal(hostedEngine({ runtime: 'coreml', format: 'mlpackage' }), 'coreml');
});

test('a model runs only where its own engine runs, not where another engine of the API does', () => {
  const info = {
    recipes: {
      llamacpp: { backends: { cuda: { state: 'installed' } } },
      onnxruntime: { backends: { cpu: { state: 'installed' } } }
    }
  };
  const steps = (recipe, device) => {
    const plan = planRoute(
      { type: 'embed', model: 'm', engine: 'lemonade', device, input: {} },
      {
        ...lemonadeEngines(info, recipe),
        model: {
          id: 'm',
          types: ['embed'],
          files: [
            { format: 'gguf', bytes: 0 },
            { format: 'onnx', bytes: 0 }
          ]
        }
      }
    );
    return plan.steps.map(s => s.device);
  };
  assert.deepEqual(
    steps('llamacpp', 'cpu'),
    [],
    'the core here runs on CUDA; ONNX being on the CPU does not change that'
  );
  assert.deepEqual(steps('llamacpp', 'cuda'), ['cuda']);
  assert.deepEqual(steps('onnxruntime', 'cpu'), ['cpu']);
});

test("LiteRT's gpu is a chip people can ask for: Metal on a Mac, WebGPU elsewhere", () => {
  const devices = os => {
    const host = lemonadeEngines({
      'OS Version': os,
      recipes: { litert: { backends: { gpu: { state: 'installed' }, cpu: { state: 'installed' } } } }
    });
    return host.capabilities.flatMap(c => c.devices);
  };
  assert.deepEqual(devices('macOS 26.2'), ['metal', 'cpu']);
  assert.deepEqual(devices('Linux'), ['webgpu', 'cpu']);
});

test("speech to text on Apple's Neural Engine is its own device", () => {
  const host = lemonadeEngines({
    recipes: { whispercpp: { backends: { metal: { state: 'installed' }, ane: { state: 'installed' } } } }
  });
  const plan = planRoute(
    { type: 'stt', model: 'w', engine: 'lemonade', device: 'ane', input: {} },
    { ...host, model: unsizedModel('stt', 'w', 'ggml') }
  );
  assert.deepEqual(
    plan.steps.map(s => s.device),
    ['ane']
  );
});

test('Mac speech stays on the graphics chip, and moves to the Neural Engine only when asked', () => {
  const host = lemonadeEngines({
    recipes: {
      whispercpp: {
        backends: { cpu: { state: 'installed' }, metal: { state: 'installed' }, ane: { state: 'installed' } }
      }
    },
    config: { whispercpp: { backend: 'metal' } }
  });
  const devices = pin =>
    planRoute(
      { type: 'stt', model: 'w', engine: 'lemonade', ...pin, input: {} },
      { ...host, model: unsizedModel('stt', 'w', 'ggml') }
    ).steps.map(s => s.device);
  assert.equal(devices({})[0], 'metal');
  assert.deepEqual(devices({ device: 'ane' }), ['ane']);
  assert.ok(host.unavailable.some(u => u.device === 'cpu' && u.reason.code === 'lemonade-config'));
});

test('only engines on our one core may lead', () => {
  assert.deepEqual(['llamacpp', 'whispercpp', 'onnxruntime', 'executorch', undefined].map(lemonadeRecipeLeads), [
    true,
    true,
    false,
    false,
    false
  ]);
});

test('Lemonade plans only the backend its config runs a recipe on', () => {
  const info = {
    recipes: { 'sd-cpp': { backends: { cuda: { state: 'installed' }, vulkan: { state: 'installed' } } } },
    config: { sdcpp: { backend: 'vulkan' } }
  };
  const hosts = lemonadeEngines(info);
  const plan = planRoute(
    { type: 'image', model: 'd', engine: 'lemonade', input: {} },
    { ...hosts, model: unsizedModel('image', 'd', 'gguf') }
  );
  assert.deepEqual(
    plan.steps.map(s => s.device),
    ['vulkan']
  );
  assert.ok(hosts.unavailable.some(u => u.device === 'cuda' && u.reason.code === 'lemonade-config'));
});

test('phone images: MNN offers OpenCL on Adreno and Mali alike, and the CPU', () => {
  for (const vendor of ['qualcomm', 'mediatek']) {
    const mnn = phoneEngines({
      os: 'android',
      vendor,
      hexagon: false,
      opencl: vendor === 'qualcomm'
    }).capabilities.find(c => c.runtime === 'mnn');
    assert.deepEqual([...mnn.devices].sort(), ['cpu', 'opencl'], vendor);
  }
});

test('phone chat asked for the GPU runs on Vulkan where llama.cpp has it, and Vulkan is not offered elsewhere', () => {
  const ask = facts =>
    planRoute(
      {
        type: 'chat',
        model: '',
        engine: 'llama.cpp',
        input: {},
        provider: { allow_fallbacks: true, prefer_devices: ['vulkan'] }
      },
      {
        ...phoneEngines({ os: 'android', hexagon: false, opencl: false, ...facts }),
        model: unsizedModel('chat', '', 'gguf')
      }
    ).steps.map(step => step.device);
  assert.deepEqual(ask({ vendor: 'exynos', vulkan: true }), ['vulkan', 'cpu']);
  assert.deepEqual(ask({ vendor: 'tensor' }), ['cpu']);
});

test('phone images: Core ML may be asked for the GPU, and sd.cpp stays off the Adreno GPU', () => {
  const devices = (facts, runtime) =>
    phoneEngines({ hexagon: false, opencl: false, ...facts })
      .capabilities.filter(c => c.runtime === runtime && c.types.includes('image'))
      .flatMap(c => [...c.devices]);
  assert.deepEqual(devices({ os: 'ios', vendor: 'apple' }, 'coreml').sort(), ['ane', 'metal']);
  assert.deepEqual(devices({ os: 'ios', vendor: 'apple' }, 'sd.cpp').sort(), ['cpu', 'metal']);
  assert.deepEqual(devices({ os: 'android', vendor: 'qualcomm' }, 'sd.cpp'), ['cpu']);
  assert.deepEqual(devices({ os: 'android', vendor: 'mediatek' }, 'sd.cpp').sort(), ['cpu', 'vulkan']);
});

test('one Lemonade recipe never lends its usable device to another', () => {
  const hosts = lemonadeEngines({
    recipes: {
      llamacpp: { backends: { cuda: { state: 'installed' }, vulkan: { state: 'installed' } } },
      'sd-cpp': {
        backends: { cuda: { state: 'unsupported', message: 'no CUDA build' }, vulkan: { state: 'installed' } }
      }
    }
  });
  const image = hosts.capabilities.find(c => c.types.includes('image'));
  const chat = hosts.capabilities.find(c => c.types.includes('chat'));
  assert.deepEqual(image.devices, ['vulkan']);
  assert.deepEqual([...chat.devices].sort(), ['cuda', 'vulkan']);
  assert.notEqual(image, chat);
});

test('a reply label that names its plan reports where it ran, not the plan', () => {
  // device names as the ggml core reports them
  assert.deepEqual(
    ['CUDA0', 'Vulkan0', 'MTL0', 'GPUOpenCL', 'HTP0', 'BLAS', 'CPU'].map(name => reportedDevice(name)),
    ['cuda', 'vulkan', 'metal', 'opencl', 'hexagon', 'cpu', 'cpu']
  );
  assert.equal(reportedDevice('Vulkan, planned CUDA'), 'vulkan');
  assert.equal(reportedDevice('CPU, planned Vulkan'), 'cpu');
  assert.equal(reportedDevice('CUDA'), 'cuda');
  assert.equal(reportedDevice('Core ML'), 'ane');
  assert.equal(reportedDevice('Core ML GPU'), 'metal');
});

test('a build that failed is reported as failed, never as a missing device', () => {
  const box = (engines, demoted = {}) => ({
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false },
    demoted,
    engines
  });
  const probeFailed = desktopEngines(
    box({
      llm: [
        { id: 'c', backend: 'cuda', usable: false },
        { id: 'v', backend: 'vulkan', usable: true }
      ]
    })
  );
  assert.equal(probeFailed.unavailable.find(u => u.device === 'cuda').reason.code, 'probe-failed');
  const demoted = desktopEngines(
    box(
      {
        llm: [
          { id: 'c', backend: 'cuda', usable: true },
          { id: 'v', backend: 'vulkan', usable: true }
        ]
      },
      { llm: ['cuda'] }
    )
  );
  assert.equal(demoted.unavailable.find(u => u.device === 'cuda').reason.code, 'failed-this-session');
  assert.ok(!demoted.capabilities.find(c => c.types.includes('chat')).devices.includes('cuda'));
});

test('an unusable device names the jobs it cannot do, so a runtime can refuse it for chat and use it for images', () => {
  const host = lemonadeEngines({
    recipes: {
      llamacpp: { backends: { cuda: { state: 'installed' }, vulkan: { state: 'installed' } } },
      'sd-cpp': { backends: { vulkan: { state: 'installed' } } }
    },
    config: { llamacpp: { backend: 'cuda' } }
  });
  const vulkan = host.unavailable.filter(u => u.device === 'vulkan');
  assert.deepEqual(
    vulkan.map(u => u.types),
    [['chat', 'embed', 'rerank', 'label', 'stt', 'tts']]
  );
  assert.ok(host.capabilities.some(c => c.types.includes('image') && c.devices.includes('vulkan')));
});

test('"npu" asks for this machine\'s NPU, runs on the GPU when it cannot, and says why', () => {
  const base = {
    platform: 'win32',
    arch: 'x64',
    nvidiaDriver: null,
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false, reason: { code: 'no-device' } },
    demoted: {}
  };
  const llm = npu => [
    { id: 'llama-openvino', backend: 'intel-npu', ...npu },
    { id: 'llama', backend: 'vulkan', usable: true },
    { id: 'llama-cpu', backend: 'cpu', usable: true }
  ];
  const fresh = desktopEngines({ ...base, engines: { llm: llm({ usable: true }) } });
  const asked = { type: 'chat', model: 'lfm3', device: 'npu', input: {} };

  const { request, family } = readChipFamily(asked, fresh);
  assert.deepEqual(family, { word: 'npu', device: 'intel-npu' });
  assert.equal(request.device, undefined);
  assert.deepEqual(request.provider, { allow_fallbacks: true, prefer_devices: ['intel-npu'] });
  const plan = planRoute(request, { ...fresh, model: unsizedModel('chat', 'lfm3', 'gguf') });
  assert.deepEqual(pairs(plan), ['llama.cpp/intel-npu', 'llama.cpp/vulkan', 'llama.cpp/cpu']);
  assert.equal(missedChip(family, 'chat', plan.steps[0], fresh), undefined);

  const reason = { code: 'driver-too-old', have: '32.0.100.4023', need: '32.0.100.5540', driver: 'Intel NPU' };
  const old = desktopEngines({ ...base, engines: { llm: llm({ usable: false, reason }) } });
  const oldRead = readChipFamily(asked, old);
  const oldPlan = planRoute(oldRead.request, { ...old, model: unsizedModel('chat', 'lfm3', 'gguf') });
  assert.equal(oldPlan.steps[0].device, 'vulkan', 'an NPU with an old driver leaves the work on the GPU');
  assert.deepEqual(missedChip(oldRead.family, 'chat', oldPlan.steps[0], old), {
    runtime: 'llama.cpp',
    device: 'intel-npu',
    reason: 'Needs Intel NPU driver 32.0.100.5540 or newer (you have 32.0.100.4023)'
  });

  const none = desktopEngines({ ...base, engines: { llm: llm({ usable: true }).slice(1) } });
  const noneRead = readChipFamily(asked, none);
  assert.deepEqual(noneRead.family, { word: 'npu' });
  const nonePlan = planRoute(noneRead.request, { ...none, model: unsizedModel('chat', 'lfm3', 'gguf') });
  assert.equal(
    missedChip(noneRead.family, 'chat', nonePlan.steps[0], none).reason,
    'This computer has no NPU engine for chat.'
  );
  assert.deepEqual(
    readChipFamily({ ...asked, device: 'vulkan' }, none).request.device,
    'vulkan',
    'a named device stays a pin'
  );
});

test('"npu" on a Windows arm64 PC with a Hexagon NPU runs search and re-ranking on its NPU, or on DirectML with the reason', () => {
  const base = {
    platform: 'win32',
    arch: 'arm64',
    nvidiaDriver: null,
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false, reason: { code: 'no-device' } },
    demoted: {},
    engines: {}
  };
  for (const type of ['embed', 'rerank']) {
    const asked = { type, model: 'Xenova/all-MiniLM-L6-v2', device: 'npu', input: {} };
    const ready = desktopEngines({ ...base, onnxQnn: { usable: true } });
    const { request, family } = readChipFamily(asked, ready);
    assert.deepEqual(family, { word: 'npu', device: 'hexagon' });
    const plan = planRoute(request, { ...ready, model: unsizedModel(type, asked.model, 'onnx') });
    assert.deepEqual(pairs(plan).slice(0, 2), ['onnxruntime/hexagon', 'onnxruntime/directml']);
    assert.equal(missedChip(family, type, plan.steps[0], ready), undefined);
    // QNN failed to start: the ladder moved to DirectML and the reply names the NPU with the reason.
    const ranOn = engineRanOn(
      plan.steps[0],
      'directml',
      undefined,
      'onnxruntime',
      'qnn: No Qualcomm NPU device was found for the QNN plugin.'
    );
    assert.equal(ranOn.device, 'directml');
    assert.deepEqual(
      ranOn.fallback_from.map(({ runtime, device, reason }) => ({ runtime, device, reason })),
      [
        {
          runtime: 'onnxruntime',
          device: 'hexagon',
          reason: 'qnn: No Qualcomm NPU device was found for the QNN plugin.'
        }
      ]
    );

    const missing = desktopEngines({ ...base, onnxQnn: { usable: false, reason: { code: 'not-installed' } } });
    const read = readChipFamily(asked, missing);
    const fallback = planRoute(read.request, { ...missing, model: unsizedModel(type, asked.model, 'onnx') });
    assert.equal(fallback.steps[0].device, 'directml');
    assert.equal(missedChip(read.family, type, fallback.steps[0], missing)?.device, 'hexagon');
  }
});

test('with no ranking passed, the cited seed still ranks: Mali chat goes to the CPU before Vulkan', async () => {
  const tab = phoneEngines({ os: 'android', vendor: 'mediatek', hexagon: false, opencl: false, vulkan: true });
  const gguf = { id: 'gemma-3-1b', types: ['chat'], files: [{ format: 'gguf', bytes: 0.8 * GB }] };
  const plan = planRoute({ type: 'chat', model: gguf.id, input: {} }, { model: gguf, ...tab });
  // The fixed device order alone would put Vulkan first.
  assert.deepEqual(pairs(plan).slice(0, 2), ['llama.cpp/cpu', 'llama.cpp/vulkan']);
  assert.match(plan.steps[0].source, /L1202/);
  const { meta } = await runRoute(plan, async step => step.device);
  assert.deepEqual(meta, { engine: 'llama.cpp', device: 'cpu', format: 'gguf', fallback_from: [] });
});

test('a ranked cell beats the fixed order, and a failed ranked step is still reported as a fallback', async () => {
  const s24u = phoneEngines({ os: 'android', vendor: 'qualcomm', hexagon: true, opencl: true });
  const gguf = { id: 'qwen3-1.7b', types: ['chat'], files: [{ format: 'gguf', bytes: 1.2 * GB }] };
  const plan = planRoute({ type: 'chat', model: gguf.id, input: {} }, { model: gguf, ...s24u });
  // Fixed order: opencl before hexagon. The measured row: the Hexagon NPU first, then the CPU (L1238).
  assert.deepEqual(pairs(plan).slice(0, 3), ['llama.cpp/hexagon', 'llama.cpp/cpu', 'llama.cpp/opencl']);
  const { meta } = await runRoute(plan, async step => {
    if (step.device === 'hexagon') throw new EngineStepError('HTP session refused');
    return step.device;
  });
  assert.equal(meta.device, 'cpu');
  assert.deepEqual(meta.fallback_from, [{ engine: 'llama.cpp', device: 'hexagon', reason: 'HTP session refused' }]);
});

test('Intel Lunar Lake: chat on the Arc GPU, the NPU after it, and the NPU when asked for', () => {
  const lnl = {
    inventory: {
      deviceClass: 'amd-intel-gpu-pc',
      devices: ['vulkan', 'intel-npu', 'cpu'].map(device => ({ device, usable: true }))
    },
    capabilities: [
      { runtime: 'llama.cpp', types: ['chat'], formats: ['gguf'], devices: ['intel-npu', 'vulkan', 'cpu'] }
    ]
  };
  const gguf = { id: 'qwen3.5-2b', types: ['chat'], files: [{ format: 'gguf', bytes: 1.3 * GB }] };
  assert.deepEqual(pairs(planRoute({ type: 'chat', model: gguf.id, input: {} }, { model: gguf, ...lnl })), [
    'llama.cpp/vulkan',
    'llama.cpp/intel-npu',
    'llama.cpp/cpu'
  ]);
  const npu = planRoute(
    { type: 'chat', model: gguf.id, input: {}, provider: { prefer_devices: ['intel-npu'] } },
    { model: gguf, ...lnl }
  );
  assert.equal(pairs(npu)[0], 'llama.cpp/intel-npu');
});

test('Lemonade MLX is ranked as MLX on a Mac, ahead of llama.cpp Metal', () => {
  const lemonadeMlx = { runtime: 'lemonade', types: ['chat'], formats: ['mlx'], devices: ['metal'] };
  const plan = planRoute(chat(), { model: qwen, capabilities: [llama, lemonadeMlx], inventory: mac });
  assert.deepEqual(pairs(plan).slice(0, 2), ['lemonade/metal', 'llama.cpp/metal']);
  assert.equal(plan.steps[0].rank, 1);
});

test('Snapdragon search runs on the NPU before the CPU, by the measured row', () => {
  const nord = phoneEngines({ os: 'android', vendor: 'qualcomm', hexagon: true, opencl: true });
  const minilm = { id: 'minilm', types: ['embed'], files: [{ format: 'gguf', bytes: 0.05 * GB }] };
  const plan = planRoute({ type: 'embed', model: minilm.id, input: {} }, { model: minilm, ...nord });
  assert.equal(pairs(plan)[0], 'llama.cpp/hexagon');
  assert.match(plan.steps[0].source, /L1070/);
});

test('an NVIDIA PC before the speed-up download runs chat on Vulkan and says CUDA waits for the download', () => {
  const base = {
    platform: 'win32',
    arch: 'x64',
    nvidiaDriver: '596.36',
    onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
    demoted: {}
  };
  const llm = [
    { id: 'llama', backend: 'vulkan', usable: true },
    { id: 'llama-cpu', backend: 'cpu', usable: true }
  ];
  const before = desktopEngines({ ...base, pack: { offered: true, installed: false }, engines: { llm } });
  const plan = planRoute(
    { type: 'chat', model: 'qwen', input: {} },
    { ...before, model: unsizedModel('chat', 'qwen', 'gguf') }
  );
  assert.equal(before.inventory.deviceClass, 'nvidia-pc', 'an NVIDIA PC is named for its GPU before the download');
  assert.equal(
    before.unavailable.find(u => u.runtime === 'llama.cpp' && u.device === 'cuda').reason.code,
    'needs-pack'
  );
  assert.deepEqual(pairs(plan), ['llama.cpp/vulkan', 'llama.cpp/cpu']);
  assert.deepEqual(missedEngine('chat', plan.steps[0], before), {
    runtime: 'llama.cpp',
    device: 'cuda',
    reason: 'Needs the NVIDIA speed-up download'
  });

  const after = desktopEngines({
    ...base,
    pack: { offered: true, installed: true },
    engines: { llm: [{ id: 'llama-cuda', backend: 'cuda', usable: true }, ...llm] }
  });
  const fast = planRoute(
    { type: 'chat', model: 'qwen', input: {} },
    { ...after, model: unsizedModel('chat', 'qwen', 'gguf') }
  );
  assert.equal(fast.steps[0].device, 'cuda');
  assert.equal(missedEngine('chat', fast.steps[0], after), undefined);

  const amd = desktopEngines({
    ...base,
    nvidiaDriver: null,
    pack: { offered: false, installed: false },
    engines: { llm }
  });
  assert.equal(
    missedEngine('chat', { runtime: 'llama.cpp', device: 'vulkan' }, amd),
    undefined,
    'no NVIDIA GPU, nothing to wait for'
  );
  assert.equal(amd.inventory.deviceClass, 'amd-intel-gpu-pc');
  const npu = [{ id: 'llama-npu', backend: 'intel-npu', usable: true }, ...llm];
  const order = engines =>
    pairs(
      planRoute({ type: 'chat', model: 'qwen', input: {} }, { ...engines, model: unsizedModel('chat', 'qwen', 'gguf') })
    );
  assert.deepEqual(
    order(desktopEngines({ ...base, pack: { offered: true, installed: false }, engines: { llm: npu } })),
    order(
      desktopEngines({ ...base, nvidiaDriver: null, pack: { offered: false, installed: false }, engines: { llm: npu } })
    ),
    'the new name keeps the same order'
  );
});

test('ONNX search waits for the speed-up download on an NVIDIA PC only', () => {
  const llm = [{ id: 'llama-cpu', backend: 'cpu', usable: true }];
  const nvidia = desktopEngines({
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: '580',
    pack: { offered: true, installed: false },
    onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
    demoted: {},
    engines: { llm }
  });
  assert.deepEqual(missedEngine('embed', { runtime: 'onnxruntime', device: 'cpu' }, nvidia), {
    runtime: 'onnxruntime',
    device: 'cuda',
    reason: 'Needs the NVIDIA speed-up download'
  });
  const amd = desktopEngines({
    platform: 'linux',
    arch: 'x64',
    nvidiaDriver: null,
    pack: { offered: false, installed: false },
    onnxCuda: { usable: false, reason: { code: 'needs-pack' } },
    demoted: {},
    engines: { llm }
  });
  assert.equal(missedEngine('embed', { runtime: 'onnxruntime', device: 'cpu' }, amd), undefined);
  assert.equal(amd.unavailable.find(u => u.runtime === 'onnxruntime' && u.device === 'cuda').reason.code, 'no-device');
});

test('Exynos chat runs on the CPU before Vulkan, by the measured row', () => {
  const s24 = phoneEngines({ os: 'android', vendor: 'exynos', vulkan: true, hexagon: false, opencl: false });
  const gguf = { id: 'gemma3-1b', types: ['chat'], files: [{ format: 'gguf', bytes: 0.8 * GB }] };
  const plan = planRoute({ type: 'chat', model: gguf.id, input: {} }, { model: gguf, ...s24 });
  assert.deepEqual(
    pairs(plan).filter(p => p.startsWith('llama.cpp')),
    ['llama.cpp/cpu', 'llama.cpp/vulkan']
  );
  assert.match(plan.steps[0].source, /L1254/);
});

test('ONNX CUDA in the pack but not yet checked is named, not skipped in silence', () => {
  const facts = {
    platform: 'win32',
    arch: 'x64',
    nvidiaDriver: '596.36',
    pack: { offered: true, installed: true },
    demoted: {},
    engines: { llm: [{ id: 'llama-cpu', backend: 'cpu', usable: true }] }
  };
  const unchecked = desktopEngines({ ...facts, onnxCuda: { usable: false, reason: { code: 'not-verified' } } });
  const notChecked = missedEngine('embed', { runtime: 'onnxruntime', device: 'directml' }, unchecked);
  assert.deepEqual({ ...notChecked, reason: undefined }, { runtime: 'onnxruntime', device: 'cuda', reason: undefined });
  assert.equal(notChecked.reason, 'Not yet tested on this computer');
  const failed = desktopEngines({ ...facts, onnxCuda: { usable: false, reason: { code: 'probe-failed' } } });
  const broke = missedEngine('tts', { runtime: 'onnxruntime', device: 'directml' }, failed);
  assert.deepEqual({ ...broke, reason: undefined }, { runtime: 'onnxruntime', device: 'cuda', reason: undefined });
  assert.notEqual(broke.reason, notChecked.reason);
  const checked = desktopEngines({ ...facts, onnxCuda: { usable: true } });
  assert.equal(missedEngine('embed', { runtime: 'onnxruntime', device: 'cuda' }, checked), undefined);
});
