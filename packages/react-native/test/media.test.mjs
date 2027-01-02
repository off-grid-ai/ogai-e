// Pictures and clips through run(), as an app calls it. The package and the router are real; the native engines, the
// files and the chip's name are what the phone would supply.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SNAPDRAGON = { os: 'android', socModel: 'SM8635', socManufacturer: 'QTI', totalMemoryBytes: 8e9 };
const PIXEL = { os: 'android', socModel: 'Tensor G4', socManufacturer: 'Google', totalMemoryBytes: 12e9 };
const ADRENO = [{ backend: 'OpenCL', type: 'gpu', deviceName: 'GPUOpenCL', description: 'QUALCOMM Adreno(TM) 735' }];
const tick = () => new Promise(resolve => setImmediate(resolve));

let phone;
const listeners = new Map();
const emit = (event, body) => [...(listeners.get(event) ?? [])].forEach(hear => hear(body));
const failure = (code, message) => Object.assign(new Error(message), { code });

/** The engine draws step by step and ends early only when it is told to, as the real one does. */
async function draws(event, input, extra) {
  // It counts the weights it loads through the same event.
  emit(event, { step: 3, totalSteps: 900 });
  for (let step = 1; step <= input.steps; step += 1) {
    await tick();
    if (phone.stopping) throw failure('CANCELLED', 'Generation cancelled');
    emit(event, { step, totalSteps: input.steps });
    if (step === 2 && input.previewInterval)
      emit(event, { step, totalSteps: input.steps, previewPath: '/cache/p.png' });
  }
  phone.files.add(input.outputPath);
  return { imagePath: input.outputPath, width: input.width, height: input.height, seed: input.seed, ...extra };
}

const sdCpp = {
  loadImageModel: async input => {
    phone.calls.push(['load', input]);
    const refused = phone.refuses?.(input);
    if (refused) throw refused;
    phone.sd = input.weight;
    return true;
  },
  unloadImageModel: async () => {
    phone.calls.push(['unload']);
    phone.sd = undefined;
    return true;
  },
  generateImage: async input => {
    phone.calls.push(['draw', input]);
    if (phone.busy) throw failure('IMAGE_BUSY', 'Image or video generation is running.');
    if (phone.pictureFails) throw failure(phone.pictureFails, 'It stopped.');
    phone.stopping = false;
    return draws('OgaiPictureProgress', input, phone.drewOn ? { device: phone.drewOn } : {});
  },
  generate: async input => {
    phone.calls.push(['film', input]);
    phone.stopping = false;
    if (phone.clipFails) throw failure(phone.clipFails(), 'Out of memory.');
    const tell = (stage, step = 0, total = 0, more = {}) => emit('OgaiVideoProgress', { stage, step, total, ...more });
    tell('conditioning', 0, 0, { backend: phone.clipOn ?? 'gpu' });
    tell('generating', 40, 700);
    for (let step = 0; step <= input.steps; step += 1) {
      await tick();
      if (phone.stopping) throw failure('VIDEO_CANCELLED', 'Video generation stopped.');
      tell('generating', step, input.steps);
    }
    tell('encoding', 0, 0, { preview: { path: `${input.outputPath}.preview.png`, width: 8, height: 8 } });
    return { path: input.outputPath };
  },
  upscaleVideo: async input => {
    phone.calls.push(['enlarge', input]);
    return { path: input.outputPath };
  },
  getVideoStatus: async path => phone.statuses?.shift() ?? (phone.statuses ? null : { path, phase: 'running' }),
  cancel: async () => {
    phone.calls.push(['stop']);
    phone.stopping = true;
  }
};

const appleEngine = {
  loadModel: async input => {
    phone.calls.push(['load', input]);
    phone.loaded = true;
    return phone.landsOn ?? input.backend;
  },
  unloadModel: async () => {
    phone.calls.push(['unload']);
    phone.loaded = false;
    return true;
  },
  isModelLoaded: async () => phone.loaded,
  generateImage: async input => {
    phone.calls.push(['draw', input]);
    if (input.useOpenCL && phone.gpuFails) throw failure('SERVER_CRASHED', 'Server process died during generation.');
    phone.stopping = false;
    return draws('OgaiPictureProgress', input, {});
  },
  cancelGeneration: async () => {
    phone.calls.push(['stop']);
    phone.stopping = true;
    return true;
  }
};
/** Local Dream, for MNN models and for models made for Qualcomm's NPU. */
const localDream = {
  ...appleEngine,
  loadModel: async input => {
    const started = await appleEngine.loadModel(input);
    if (phone.loadFails) throw failure('SERVER_FAILED', 'The picture engine did not start.');
    return started;
  },
  unloadModel: async () => (await appleEngine.unloadModel()) && !phone.stillInUse,
  hasOpenCLCache: async () => false,
  clearOpenCLCache: async () => 2
};
const coreMl = {
  ...appleEngine,
  loadModel: async input => {
    await phone.onLoad?.();
    return appleEngine.loadModel(input);
  },
  // It gives the model's memory back after each picture.
  generateImage: async input => {
    if (phone.onDraw) {
      phone.calls.push(['draw', input]);
      phone.loaded = false;
      await phone.onDraw();
    }
    // Apple's own scheduler draws one step more than it is asked for, and counts it.
    const drawn = await appleEngine.generateImage({ ...input, steps: input.steps + 1 });
    phone.loaded = false;
    return drawn;
  }
};

const under = (path, dir) => path.startsWith(`${dir}/`);
const files = {
  CachesDirectoryPath: '/cache',
  DocumentDirectoryPath: '/documents',
  exists: async path => phone.files.has(path),
  mkdir: async () => {},
  unlink: async path => void phone.files.delete(path),
  readFile: async path => `bytes of ${path}`,
  writeFile: async (path, contents) => {
    phone.files.add(path);
    phone.calls.push(['write', path, contents]);
  },
  readDir: async dir => {
    const names = new Set([...phone.files].filter(p => under(p, dir)).map(p => p.slice(dir.length + 1).split('/')[0]));
    return [...names].map(name => ({ name, path: `${dir}/${name}`, isFile: () => phone.files.has(`${dir}/${name}`) }));
  }
};
const screen = new Set();
/** The person goes to another app, or comes back. */
const go = state => {
  phone.screen = state;
  [...screen].forEach(hear => hear(state));
};
const native = {
  AppState: {
    get currentState() {
      return phone.screen ?? 'active';
    },
    addEventListener: (_event, hear) => {
      screen.add(hear);
      return { remove: () => screen.delete(hear) };
    }
  },
  Platform: {
    get OS() {
      return phone.identity.os;
    },
    get Version() {
      return phone.osVersion;
    }
  },
  NativeEventEmitter: class {
    addListener(event, hear) {
      const all = listeners.get(event) ?? new Set();
      listeners.set(event, all.add(hear));
      return { remove: () => all.delete(hear) };
    }
  },
  NativeModules: {
    OgaiDevice: { identity: async () => phone.identity },
    get OgaiSdCpp() {
      return phone.without ? undefined : sdCpp;
    },
    get OgaiLocalDream() {
      return phone.without || phone.withoutLocalDream ? undefined : localDream;
    },
    get OgaiCoreMl() {
      return phone.without ? undefined : coreMl;
    }
  }
};
const llama = {
  initLlama: async () => ({}),
  getBackendDevicesInfo: async () => phone.devices,
  toggleNativeLog: async () => {},
  addNativeLogListener: () => ({ remove: () => {} })
};
const BOUNDARY = { 'react-native': native, '@ogai/llama.rn': llama, '@dr.pogodin/react-native-fs': files };
const load = Module._load;
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

let ogai;
/** The app as it starts: a fresh package. */
const start = () => {
  const path = require.resolve('../lib/index.js');
  delete require.cache[path];
  ogai = require(path);
};
const CHECKPOINT = '/models/sd/realvisxl-lightning-Q4_0.gguf';
const MNN = '/models/absolute-reality/output_512/unet.mnn';
const WAN = '/models/wan/Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf';
const WAN_FILES = [WAN, '/models/wan/wan2.2_vae.safetensors', '/models/wan/umt5-xxl-encoder-Q3_K_S.gguf'];
beforeEach(() => {
  phone = { identity: PIXEL, devices: [], calls: [], files: new Set([CHECKPOINT, MNN, ...WAN_FILES]), osVersion: 35 };
  listeners.clear();
  start();
});
const called = name => phone.calls.filter(([what]) => what === name).map(([, input]) => input);
const picture = (more = {}, options) =>
  ogai.run(
    { type: 'image', model: CHECKPOINT, ...more, input: { prompt: 'a boat', steps: 4, ...more.input } },
    options
  );
const clip = (more = {}, options) =>
  ogai.run({ type: 'video', model: WAN, ...more, input: { prompt: 'a boat', ...more.input } }, options);

test('a picture comes back as a file, with its settings and where it was drawn', async () => {
  phone.drewOn = 'vulkan';
  const made = await picture({ input: { seed: 7 }, params: { folder: '/documents/pictures' } });
  assert.equal(made.data.length, 1);
  assert.match(made.data[0].path, /^\/documents\/pictures\/.+\.png$/);
  assert.equal(made.data[0].seed, 7);
  assert.equal(made.size, '512x512');
  assert.deepEqual([made.ran_on.runtime, made.ran_on.device, made.ran_on.fallback_from], ['sd.cpp', 'vulkan', []]);
});

test('progress tells the picture’s own steps and previews, not the engine’s other counters', async () => {
  const seen = [];
  await picture({}, { onProgress: progress => seen.push(progress) });
  assert.deepEqual(
    seen.filter(({ phase, preview }) => phase === 'drawing' && !preview).map(({ step, total }) => [step, total]),
    [1, 2, 3, 4].map(step => [step, 4])
  );
  assert.equal(seen.find(({ preview }) => preview).preview, 'file:///cache/p.png');
});

test('a picture to start from, LoRAs and the sampler reach the engine', async () => {
  const loras = [{ path: '/loras/ink.safetensors', weight: 0.6 }];
  await picture({ input: { image: 'data:image/png;base64,QUJD', strength: 0.4, loras, sampler: 'euler' } });
  const [asked] = called('draw');
  assert.deepEqual([asked.startImage, asked.strength, asked.loras, asked.sampler], ['QUJD', 0.4, loras, 'euler']);
});

test('several pictures each get the next seed, on one loaded model', async () => {
  const { data } = await picture({ input: { n: 3, seed: 5 } });
  assert.deepEqual(
    data.map(({ seed }) => seed),
    [5, 6, 7]
  );
  assert.equal(new Set(data.map(({ path }) => path)).size, 3);
  assert.equal(called('load').length, 1);
});

test('Stop ends a picture and says so', async () => {
  const stop = new AbortController();
  const making = picture({}, { signal: stop.signal, onProgress: ({ step }) => step === 2 && stop.abort() });
  await assert.rejects(making, { code: 'stopped', status: 499 });
  assert.equal(called('stop').length, 1);
});

test('Stop keeps the pictures that were already finished', async () => {
  const stop = new AbortController();
  let finished = 0;
  const { data } = await picture(
    { input: { n: 3 } },
    {
      signal: stop.signal,
      onProgress: ({ step, preview }) => {
        if (step === 4 && !preview) finished += 1;
        if (finished === 1 && step === 2) stop.abort();
      }
    }
  );
  assert.equal(data.length, 1);
});

test('a model the GPU cannot load is drawn on the processor, with the reason', async () => {
  phone.refuses = ({ cpuOnly }) => !cpuOnly && new Error('Vulkan ran out of memory.');
  const { ran_on } = await picture();
  assert.equal(ran_on.device, 'cpu');
  assert.deepEqual(
    [ran_on.fallback_from[0].device, ran_on.fallback_from[0].reason],
    ['vulkan', 'Vulkan ran out of memory.']
  );
});

test('on a Snapdragon a stable-diffusion.cpp picture never goes to the GPU, whose driver crashes', async () => {
  Object.assign(phone, { identity: SNAPDRAGON, devices: ADRENO });
  await picture();
  assert.deepEqual(
    called('load').map(({ cpuOnly }) => cpuOnly),
    [true]
  );
});

test('a second job while the engine is busy is refused at once, not tried on every chip', async () => {
  phone.busy = true;
  await assert.rejects(picture(), { code: 'busy', status: 409 });
  assert.equal(called('draw').length, 1);
});

test('what is wrong with a request is said before a model loads', async () => {
  await assert.rejects(picture({ input: { prompt: ' ' } }), /Describe the picture/);
  await assert.rejects(picture({ input: { size: 'large' } }), /512x512/);
  assert.deepEqual(phone.calls, []);
});

test('an MNN model draws on an Adreno GPU, and on the processor of any other phone', async () => {
  assert.equal((await picture({ model: MNN })).ran_on.device, 'cpu');
  assert.equal(called('draw')[0].useOpenCL, false);
});

test('a GPU that fails costs time, never the picture, and is not tried again', async () => {
  Object.assign(phone, { identity: SNAPDRAGON, devices: ADRENO, gpuFails: true });
  const first = await picture({ model: MNN });
  assert.deepEqual([first.ran_on.device, first.ran_on.fallback_from[0].device], ['cpu', 'opencl']);
  assert.equal(first.data.length, 1);
  await ogai.unload('image');
  await picture({ model: MNN });
  assert.deepEqual(
    called('draw').map(({ useOpenCL }) => useOpenCL),
    [true, false, false]
  );
});

test('an iPhone picture tells each step it draws, and never claims a chip', async () => {
  Object.assign(phone, { identity: { os: 'ios', totalMemoryBytes: 6e9 }, osVersion: '18.5' });
  phone.files.add('/models/core/Unet.mlmodelc');
  start();
  const seen = [];
  const { ran_on } = await picture(
    { model: '/models/core/Unet.mlmodelc', params: { preview_every: 0 } },
    { onProgress: ({ phase, step, total }) => phase === 'drawing' && step && total < 10 && seen.push([step, total]) }
  );
  assert.deepEqual(
    seen,
    [1, 2, 3, 4, 5].map(step => [step, 5])
  );
  assert.deepEqual([ran_on.runtime, ran_on.device, ran_on.planned.device], ['coreml', 'unknown', 'ane']);
});

test("an engine's own code for what went wrong reaches the app", async () => {
  Object.assign(phone, { identity: SNAPDRAGON, devices: ADRENO, gpuFails: true });
  await ogai.load({ type: 'image', model: MNN });
  await assert.rejects(picture({ model: MNN }), { code: 'SERVER_CRASHED' });
  await ogai.unload('image');
  phone.loadFails = true;
  await assert.rejects(ogai.load({ type: 'image', model: MNN }), { code: 'SERVER_FAILED' });
});

test('a picture an iPhone cuts off says so, is not started on a slower chip, and the model is loaded afresh', async () => {
  await picture();
  phone.pictureFails = 'IMAGE_BACKGROUND_INTERRUPTED';
  await assert.rejects(picture(), { code: 'interrupted' });
  assert.equal(called('draw').length, 2);
  delete phone.pictureFails;
  const loads = called('load').length;
  await picture();
  assert.equal(called('load').length, loads + 1);
});

test('a Core ML picture that fails because the person left is cut off, not wrong, and one that fails in front is', async () => {
  const model = '/models/core/Unet.mlmodelc';
  Object.assign(phone, { identity: { os: 'ios', totalMemoryBytes: 6e9 }, osVersion: '18.5' });
  phone.files.add(model);
  start();
  const fails = async () => {
    throw failure('ERR_GENERATION', 'Pipeline failed during image generation: the GPU is not permitted.');
  };
  const cutOff = { code: 'interrupted' };

  phone.onDraw = async () => (go('background'), fails());
  await assert.rejects(picture({ model }), cutOff, 'off screen');
  assert.equal(called('draw').length, 1, 'no other chip is tried');
  go('active');

  phone.onDraw = async () => (go('background'), go('active'), fails());
  await assert.rejects(picture({ model }), cutOff, 'iOS held the app, and the failure comes once the person is back');

  phone.onDraw = fails;
  await assert.rejects(picture({ model }), { code: 'ERR_GENERATION' }, 'in front, also after an earlier leave');

  delete phone.onDraw;
  phone.onLoad = async () => (go('background'), fails());
  await assert.rejects(picture({ model }), cutOff, 'while its model was loading');
  go('active');

  delete phone.onLoad;
  assert.equal((await picture({ model })).data.length, 1, 'asked again, it is drawn');
  assert.equal(screen.size, 0, 'nobody listens any more');
});

test('an Android picture that fails off screen has failed: Android keeps the chip there', async () => {
  Object.assign(phone, { pictureFails: 'IMAGE_FAILED', screen: 'background' });
  await assert.rejects(picture(), { code: 'IMAGE_FAILED' });
});

test('a stopped picture leaves no file behind', async () => {
  const stop = new AbortController();
  const folder = '/documents/pictures';
  await assert.rejects(
    // At the last step: the engine has the whole picture, and nobody wants it any more.
    picture(
      { model: MNN, params: { folder } },
      { signal: stop.signal, onProgress: ({ step, total }) => step && step === total && stop.abort() }
    ),
    { code: 'stopped' }
  );
  assert.deepEqual(
    [...phone.files].filter(path => under(path, folder)),
    []
  );
});

test('a stopped MNN engine is loaded again for the next picture', async () => {
  const stop = new AbortController();
  await assert.rejects(
    picture({ model: MNN }, { signal: stop.signal, onProgress: ({ step }) => step === 1 && stop.abort() }),
    { code: 'stopped' }
  );
  assert.equal((await picture({ model: MNN })).data.length, 1);
  assert.equal(called('load').length, 2);
});

test('a Qualcomm model runs on a Snapdragon’s NPU, and on no other phone', async () => {
  const model = '/models/dream/qnn_models_8gen2/unet.bin';
  phone.files.add(model);
  await assert.rejects(picture({ model }));
  assert.deepEqual(called('load'), []);
  phone.identity = SNAPDRAGON;
  start();
  assert.equal((await picture({ model })).ran_on.device, 'hexagon');
});

test('a Snapdragon takes the build made for its chip, and one whose NPU is too old draws none of them', async () => {
  const builds = { 'SM8650-AB': '8gen2', SM8475: '8gen1', SM7435: 'min', SM8250: undefined, 'Tensor G4': undefined };
  for (const [chip, build] of Object.entries(builds)) assert.equal(ogai.qualcommPictureBuild(chip), build, chip);
  const model = '/models/dream/qnn_models_min/unet.bin';
  phone.files.add(model);
  phone.identity = { ...SNAPDRAGON, socModel: 'SM8250' };
  start();
  await assert.rejects(picture({ model }));
  assert.deepEqual(called('load'), []);
});

test('an iPhone draws on the chip that works for its memory and iOS version, and reloads after each picture', async () => {
  const model = '/models/sd15/Unet.mlmodelc';
  phone.files.add(`${model}/weights`);
  for (const [memory, version, preferGpu] of [
    [7.9e9, '26.1', true],
    [6e9, '26.1', false],
    [7.9e9, '18.5', false]
  ]) {
    Object.assign(phone, { identity: { os: 'ios', totalMemoryBytes: memory }, osVersion: version, calls: [] });
    start();
    await picture({ model });
    await picture({ model });
    assert.deepEqual(
      called('load').map(asked => asked.preferGpu),
      [preferGpu, preferGpu],
      `${memory} ${version}`
    );
  }
});

test('a model folder people already downloaded is found, however deep its files sit', async () => {
  assert.equal(await ogai.pictureModelIn('/models/absolute-reality'), MNN);
  assert.equal(await ogai.pictureModelIn('/models/sd'), CHECKPOINT);
  phone.files = new Set(
    ['ae.safetensors', 'qwen3-4b-instruct-2507-Q4.gguf', 'z_image_turbo-Q4_K.gguf'].map(n => `/z/${n}`)
  );
  assert.equal(await ogai.pictureModelIn('/z'), '/z/z_image_turbo-Q4_K.gguf');
  await picture({ model: '/z/z_image_turbo-Q4_K.gguf' });
  const [asked] = called('load');
  assert.deepEqual([asked.vae, asked.llm], ['/z/ae.safetensors', '/z/qwen3-4b-instruct-2507-Q4.gguf']);
  assert.equal(await ogai.pictureModelIn('/nothing'), undefined);
});

test('a model with a file missing says which', async () => {
  phone.files = new Set(['/z/z_image_turbo-Q4_K.gguf']);
  await assert.rejects(picture({ model: '/z/z_image_turbo-Q4_K.gguf' }), { code: 'model_incomplete' });
  phone.files = new Set([WAN]);
  await assert.rejects(clip(), /wan2\.2_vae\.safetensors/);
});

test('unload stops the picture being drawn, then gives the memory back', async () => {
  const drawing = picture();
  while (!called('draw').length) await tick();
  await ogai.unload('image');
  assert.equal((await drawing.catch(error => error)).code, 'stopped');
  assert.equal(phone.sd, undefined);
});

test('a model the NPU refuses falls back in words when the engine used the processor instead', async () => {
  const model = '/models/dream/unet.bin';
  phone.files.add(model);
  Object.assign(phone, { identity: SNAPDRAGON, landsOn: 'mnn' });
  start();
  const { ran_on } = await picture({ model });
  assert.equal(ran_on.device, 'cpu');
  assert.match(ran_on.fallback_from[0].reason, /did not load on hexagon/);
});

// Hexagon v68, v69, v73, v75, v79 and v81.
for (const socModel of ['SM8350', 'SM8450', 'SM8550', 'SM8650', 'SM8750', 'SM8850'])
  test(`an NPU that will not load a picture model says so, and the next model draws (${socModel})`, async () => {
    const model = '/models/dream/unet.bin';
    phone.files.add(model);
    Object.assign(phone, { identity: { ...SNAPDRAGON, socModel }, loadFails: true });
    start();
    await assert.rejects(picture({ model }), /The picture engine did not start/);
    assert.deepEqual(
      called('load').map(({ backend }) => backend),
      ['qnn']
    );
    phone.loadFails = false;
    assert.equal((await picture({ model: MNN })).ran_on.device, 'cpu');
  });

test('a phone that says the picture model is still in use is asked again', async () => {
  await picture({ model: MNN });
  phone.stillInUse = true;
  assert.equal(await ogai.freePictureMemory(), false);
  phone.stillInUse = false;
  assert.equal(await ogai.freePictureMemory(), true);
});

test('an app can see and redo the GPU’s own preparation of an MNN model', async () => {
  const folder = '/models/absolute-reality';
  assert.deepEqual([await ogai.pictureGpuReady(folder), await ogai.preparePictureGpuAgain(folder)], [false, 2]);
});

test('an app built without the engines says how to add them', async () => {
  phone.without = true;
  await assert.rejects(picture(), { code: 'engine_missing' });
  assert.equal(await ogai.clipStatus('/documents/clips/1.mp4'), null);
});

test('an app that did not ask for Local Dream says why its models cannot draw, and still draws the others', async () => {
  phone.withoutLocalDream = true;
  for (const model of [MNN, MNN.replace('.mnn', '.bin')]) {
    phone.identity = SNAPDRAGON;
    await assert.rejects(picture({ model }), error => {
      assert.equal(error.code, 'engine_missing');
      assert.match(error.message, /built without Local Dream.*stable-diffusion\.cpp model.*ogaiLocalDream = true/);
      return true;
    });
  }
  assert.equal((await picture()).type, 'image');
});

test('a clip comes back as a file, made with the model’s own settings and files', async () => {
  const made = await clip({ params: { path: '/documents/clips/1.mp4' } });
  assert.deepEqual([made.path, made.size, made.fps, made.steps], ['/documents/clips/1.mp4', '960x544', 24, 4]);
  const [asked] = called('film');
  assert.deepEqual([asked.sampler, asked.flowShift, asked.encoder], ['lcm', 8, WAN_FILES[2]]);
  assert.equal(asked.taesd, undefined);
});

test('the small decoder is used when it is there', async () => {
  phone.files.add('/models/wan/taew2_2.safetensors');
  await clip();
  assert.equal(called('film')[0].taesd, '/models/wan/taew2_2.safetensors');
});

test('a size below what the model was trained at is raised, unless the app says this phone needs it', async () => {
  assert.equal((await clip({ input: { width: 480, height: 272 } })).size, '832x480');
  assert.equal((await clip({ input: { width: 480, height: 272, allow_small: true } })).size, '480x272');
});

test('a clip tells its steps, its chip and its preview', async () => {
  const seen = [];
  await clip({ params: { path: '/c/1.mp4' } }, { onProgress: progress => seen.push(progress) });
  assert.deepEqual(
    seen.filter(({ phase }) => phase === 'drawing').map(({ step }) => step),
    [0, 1, 2, 3, 4]
  );
  assert.equal(seen.find(({ phase }) => phase === 'loading').device, 'vulkan');
  assert.equal(seen.at(-1).preview, 'file:///c/1.mp4.preview.png');
});

test('a clip says which chip really made it', async () => {
  Object.assign(phone, { identity: SNAPDRAGON, devices: ADRENO });
  assert.equal((await clip()).ran_on.device, 'opencl');
  phone.clipOn = 'npu';
  assert.equal((await clip()).ran_on.device, 'hexagon');
});

test('guidance 0 is drawn as 0, not as the model’s own', async () => {
  await clip({ input: { guidance: 0 } });
  await clip();
  assert.deepEqual(
    called('film').map(({ guidance }) => guidance),
    [0, 1]
  );
});

test('a clip starts from a photo, which is not left behind', async () => {
  await clip({ input: { image: 'QUJD' } });
  const [, path, contents] = phone.calls.find(([what]) => what === 'write');
  assert.equal(contents, 'QUJD');
  assert.equal(called('film')[0].initImage, path);
  assert.equal(phone.files.has(path), false);
});

test('Stop ends a clip, and it can go on from its last step', async () => {
  const stop = new AbortController();
  const making = clip({}, { signal: stop.signal, onProgress: ({ step }) => step === 2 && stop.abort() });
  await assert.rejects(making, { code: 'stopped' });
  await clip({ params: { resume: true } });
  assert.equal(called('film')[1].resume, true);
});

test('a clip that fails or is cut off says so, and is not started over on a slower chip', async () => {
  phone.clipFails = () => 'VIDEO_FAILED';
  await assert.rejects(clip(), { code: 'clip_failed', message: 'Out of memory.' });
  phone.clipFails = () => 'VIDEO_BACKGROUND_INTERRUPTED';
  await assert.rejects(clip(), { code: 'interrupted' });
  assert.equal(called('film').length, 2);
});

// An app that was closed in the middle of a clip asks for it when it opens. An error here left the clip with no card.
test('on iPhone, where a clip ends with the app, a clip from before is not running', async t => {
  const { getVideoStatus } = sdCpp;
  delete sdCpp.getVideoStatus;
  t.after(() => Object.assign(sdCpp, { getVideoStatus }));
  assert.equal(await ogai.clipStatus('/documents/clips/1.mp4'), null);
  await assert.rejects(clip({ params: { path: '/c/1.mp4', rejoin: true } }), { code: 'not_running' });
});

test('after a reload the app follows the clip the engine is still making', async () => {
  const at = more => ({ path: '/c/1.mp4', stage: 'generating', step: 3, total: 4, ...more });
  phone.statuses = [at({ phase: 'running' }), at({ phase: 'succeeded', step: 4 })];
  const seen = [];
  const params = { path: '/c/1.mp4', rejoin: true };
  const made = await clip({ params }, { onProgress: ({ step }) => seen.push(step) });
  assert.equal(made.path, '/c/1.mp4');
  assert.deepEqual(seen, [3, 4]);
  assert.deepEqual(called('film'), []);
  phone.statuses = [];
  await assert.rejects(clip({ params }), { code: 'not_running' });
});

test('an iPhone that cuts a clip off says why', async () => {
  const why = [];
  const making = clip({}, { onInterrupted: reason => why.push(reason) });
  while (!called('film').length) await tick();
  emit('OgaiVideoProgress', { interruption: 'backgrounded' });
  await making;
  assert.deepEqual(why, ['backgrounded']);
});

test('a clip is made larger with an upscaling model', async () => {
  const made = await ogai.run({
    type: 'video',
    model: '/models/RealESRGAN_x4plus.gguf',
    input: { video: 'file:///c/1.mp4', scale: 2 },
    params: { path: '/c/2.mp4' }
  });
  assert.equal(made.path, '/c/2.mp4');
  assert.deepEqual(called('enlarge')[0], {
    inputPath: '/c/1.mp4',
    outputPath: '/c/2.mp4',
    modelPath: '/models/RealESRGAN_x4plus.gguf',
    scale: 2
  });
});
