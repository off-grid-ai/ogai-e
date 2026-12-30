// A search model on a Snapdragon's AI chip, as an app calls it: run({ type: 'embed', model: '….onnx' }). Only what the
// phone supplies is faked: ONNX Runtime, llama.cpp and the chip's name.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The phone under test: its chip, how its engines behave, and what is open now. */
let phone;
let sdk;

/** The same model gives the same vector for the same words on both engines; the chip's is a little off. */
const vector = (words, off) => Array.from({ length: 8 }, (_, i) => Math.sin(i + words * 0.3 + off));

const onnx = {
  open: async path => {
    if (phone.openError) throw new Error(phone.openError);
    phone.open.add(path);
    return { id: 1, device: phone.landsOn ?? 'hexagon' };
  },
  embed: async (_id, tokens) => {
    if (phone.runError) throw new Error(phone.runError);
    phone.asked.push(tokens);
    return vector(tokens.length - 2, phone.wrong ? 2 : 0.05);
  },
  close: async () => phone.open.delete('/models/search.onnx')
};
const llama = {
  getBackendDevicesInfo: async () => [{ backend: 'CPU', type: 'cpu', deviceName: 'CPU' }],
  toggleNativeLog: async () => {},
  addNativeLogListener: () => ({ remove() {} }),
  loadLlamaModelInfo: async () => ({ 'general.architecture': 'bert' }),
  initLlama: async params => {
    phone.open.add(params.model);
    phone.loads.push(params);
    return {
      gpu: false,
      devices: ['CPU'],
      model: { nEmbd: 8, metadata: {} },
      tokenize: async text => ({ tokens: text.split(' ').map(word => word.length) }),
      embedding: async text => ({ embedding: vector(text.split(' ').length, 0) }),
      release: async () => phone.open.delete(params.model)
    };
  }
};
const BOUNDARY = {
  'react-native': {
    NativeModules: {
      OgaiDevice: { identity: async () => phone.identity },
      get OgaiOnnx() {
        return phone.built === false ? undefined : onnx;
      }
    },
    NativeEventEmitter: class {
      addListener() {
        return { remove() {} };
      }
    },
    Platform: { OS: 'android' }
  },
  '@ogai/llama.rn': llama,
  '@dr.pogodin/react-native-fs': {
    DocumentDirectoryPath: '/docs',
    exists: async () => false,
    readFile: async () => {
      throw new Error('ENOENT');
    },
    mkdir: async () => {},
    writeFile: async () => {},
    unlink: async () => {},
    readDir: async () => []
  }
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

beforeEach(() => {
  phone = { identity: { os: 'android', socModel: 'SM8635' }, open: new Set(), asked: [], loads: [] };
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
});

const MODEL = '/models/search.onnx';
const LOAD = { tokenizer: '/models/search.gguf' };
const embed = (input, extra = {}) => sdk.run({ type: 'embed', model: MODEL, load: LOAD, input: { input }, ...extra });

test('texts are read on the AI chip, once it gave what the CPU gives', async () => {
  const reply = await embed(['a fox', 'three small foxes']);
  assert.deepEqual(reply.embeddings, [vector(2, 0.05), vector(3, 0.05)]);
  const { runtime, device, fallback_from } = reply.ran_on;
  assert.deepEqual([runtime, device, fallback_from], ['onnxruntime', 'hexagon', []]);
  // The model reads each text between its two marks.
  assert.deepEqual(phone.asked.slice(1), [
    [101, 1, 3, 102],
    [101, 5, 5, 5, 102]
  ]);
  assert.equal(phone.loads[0].model, '/models/search.gguf');
  assert.equal(phone.loads[0].n_gpu_layers, 0);
});

test('a text longer than the model takes is cut, marks and all', async () => {
  await embed('fox '.repeat(900).trim());
  assert.equal(phone.asked[1].length, 256);
  assert.equal(phone.asked[1].at(-1), 102);
});

test('unload closes the model on the chip and its twin on the CPU', async () => {
  await sdk.load({ type: 'embed', model: MODEL, load: LOAD });
  assert.deepEqual([...phone.open].sort(), ['/models/search.gguf', MODEL]);
  assert.equal(sdk.loadedModel('embed').ran_on.device, 'hexagon');
  await sdk.unload('embed');
  assert.deepEqual([...phone.open], []);
});

for (const [name, fault, reason] of [
  ['gives something else', { wrong: true }, /gave wrong results/],
  ['leaves the work to the CPU', { landsOn: 'cpu' }, /ran on cpu/],
  ['does not start', { openError: 'QNN error 4000' }, /QNN error 4000/]
])
  test(`a chip that ${name} is refused with the reason, and nothing stays open`, async () => {
    Object.assign(phone, fault);
    await assert.rejects(embed('a fox'), reason);
    assert.deepEqual([...phone.open], []);
  });

test('a chip that stops partway is an error, and the next text loads the model again', async () => {
  await sdk.load({ type: 'embed', model: MODEL, load: LOAD });
  phone.runError = 'The DSP restarted';
  await assert.rejects(embed('a fox'), /The DSP restarted/);
  phone.runError = undefined;
  assert.equal((await embed('a fox')).ran_on.device, 'hexagon');
  assert.equal(phone.loads.length, 2);
});

test('it says what is missing: the twin, the engine, or the chip', async () => {
  await assert.rejects(embed('a fox', { load: undefined }), { status: 400 });
  phone.built = false;
  await assert.rejects(embed('a fox'), /ogaiOnnx/);
});

for (const socModel of ['Tensor G5', 'SM8250', undefined])
  test(`no AI chip for it on ${socModel}: refused before anything loads`, async () => {
    phone.identity = { os: 'android', socModel };
    await assert.rejects(embed('a fox'), { status: 422 });
    assert.deepEqual(phone.loads, []);
  });
