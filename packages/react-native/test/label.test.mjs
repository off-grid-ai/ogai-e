// run({ type: 'label' }) as an app calls it. Only what the phone supplies is faked: ExecuTorch and the chip's name.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The phone under test: what its engine does, and what it was asked. */
let phone;
let sdk;
const note = (what, ...args) => phone.calls.push([what, ...args]);
const did = what => phone.calls.filter(([name]) => name === what).map(([, ...args]) => args);

const BOUNDARY = {
  'react-native': {
    NativeModules: {
      OgaiDevice: { identity: async () => phone.identity },
      get OgaiPicture() {
        return phone.oldApp ? undefined : reader;
      }
    },
    NativeEventEmitter: class {
      addListener() {
        return { remove() {} };
      }
    },
    Platform: {
      get OS() {
        return phone.identity.os;
      }
    }
  },
  '@ogai/llama.rn': { getBackendDevicesInfo: async () => [], toggleNativeLog: async () => {} },
  '@dr.pogodin/react-native-fs': {},
  'react-native-executorch': {
    wrapAsync:
      job =>
      async (...args) =>
        job(...args),
    loadModel: (path, options) => {
      note('open', path, options);
      if (phone.refuses) throw new Error('bad program');
      const shape = (phone.shape ?? [1, 3, 2, 4]).map(value => ({ kind: 'constant', value }));
      return { schema: { forward: { inputs: [{ kind: 'Tensor', shape }] } }, dispose: () => note('close') };
    },
    createClassifier: async model => {
      note('load', model);
      return {
        // The likeliest first, as the real one answers.
        classify: async picture => {
          note('look', picture);
          return phone.scores
            .map((confidence, label) => ({ label, confidence }))
            .filter(({ confidence }) => confidence !== undefined)
            .sort((a, b) => b.confidence - a.confidence);
        },
        dispose: () => note('free')
      };
    }
  }
};
const PIXELS = Uint8Array.from({ length: 24 }, (_, at) => at * 10);
const reader = {
  read: async (path, width, height) => {
    note('read', path, width, height);
    if (phone.unreadable) throw new Error('decode failed');
    return Buffer.from(PIXELS).toString('base64');
  }
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

beforeEach(() => {
  phone = { identity: { os: 'android', socModel: 'SM8635' }, calls: [], scores: [0.02, 0.98] };
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
});

const LOAD = { labels: ['NSFW', 'SFW'], pixels: { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] } };
const look = (extra = {}) =>
  sdk.run({ type: 'label', model: '/app/safety.pte', load: LOAD, input: { image: '/pictures/a.png' }, ...extra });

for (const os of ['android', 'ios'])
  test(`a picture gets a score for each of the model's labels, the likeliest first, on ${os}`, async () => {
    phone.identity = { os };
    const reply = await look();
    assert.deepEqual(reply.items, [
      { label: 'SFW', score: 0.98, index: 1 },
      { label: 'NSFW', score: 0.02, index: 0 }
    ]);
    assert.deepEqual([reply.type, reply.model], ['label', '/app/safety.pte']);
    assert.deepEqual([reply.ran_on.runtime, reply.ran_on.device], ['executorch', 'cpu']);
    // The model takes pictures 4 wide and 2 high.
    assert.deepEqual(did('read'), [['/pictures/a.png', 4, 2]]);
    assert.deepEqual(did('look'), [[{ data: PIXELS, width: 4, height: 2, format: 'rgb', layout: 'hwc' }]]);
    assert.deepEqual(did('load'), [
      [
        {
          modelPath: '/app/safety.pte',
          modelOpts: {
            labels: [0, 1],
            resizeMode: 'stretch',
            interpolation: 'linear',
            normalizeOpts: { alpha: Array(3).fill(1 / 127.5), beta: [-1, -1, -1] }
          }
        }
      ]
    ]);
    assert.equal(did('close').length, 1);
  });

test('two outputs with one name keep their own scores', async () => {
  const { items } = await look({ load: { labels: ['other', 'other'] } });
  assert.deepEqual(items, [
    { label: 'other', score: 0.98, index: 1 },
    { label: 'other', score: 0.02, index: 0 }
  ]);
  assert.deepEqual(did('load')[0][0].modelOpts.normalizeOpts, { alpha: 1 / 255, beta: 0 });
});

test('an app that was not rebuilt is told so', async () => {
  phone.oldApp = true;
  await assert.rejects(look(), /Rebuild the app/);
});

test('the model stays for the next picture, and unload gives its memory back', async () => {
  await look();
  await look({ input: { image: 'file:///pictures/b.png' } });
  assert.equal(did('read')[1][0], '/pictures/b.png');
  assert.equal(did('load').length, 1);
  await sdk.unload('label');
  assert.equal(did('free').length, 1);
});

for (const [name, fault, reason] of [
  ['will not load', { refuses: true }, /bad program/],
  ['takes no picture of one size', { shape: [] }, /one size/],
  ['cannot read the picture', { unreadable: true }, /decode failed/],
  ['leaves a label out', { scores: [undefined, 1] }, /no score for NSFW/],
  ['gives a score that is no number', { scores: [NaN, 1] }, /no score for NSFW/]
])
  test(`a model that ${name} is an error, never an answer`, async () => {
    Object.assign(phone, fault);
    await assert.rejects(look(), reason);
  });

test('what it cannot use is refused before the model loads', async () => {
  await assert.rejects(look({ input: {} }), { status: 400 });
  await assert.rejects(look({ input: { image: 'https://x/a.png' } }), { status: 400 });
  await assert.rejects(look({ input: { image: '/a.png', labels: ['cat'] } }), { status: 400 });
  await assert.rejects(look({ load: undefined }), { status: 400 });
  assert.deepEqual(did('load'), []);
});
