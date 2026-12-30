// run({ type: 'label' }) as an app calls it. Only what the phone supplies is faked: ExecuTorch and the chip's name.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The phone under test: what its engine does, and what it was asked. */
let phone;
let sdk;
let given;
const note = (what, ...args) => phone.calls.push([what, ...args]);
const did = what => phone.calls.filter(([name]) => name === what).map(([, ...args]) => args);

const BOUNDARY = {
  'react-native': {
    NativeModules: { OgaiDevice: { identity: async () => phone.identity } },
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
  'react-native-executorch/legacy': {
    initExecutorch: ({ resourceFetcher }) => (given = resourceFetcher),
    ClassificationModule: {
      fromCustomModel: async (model, config) => {
        // The library reads its model through the downloader, as the real one does.
        await given.fetch(() => {}, model);
        note('load', model, config);
        if (phone.refuses) throw new Error('bad program');
        return {
          forward: async picture => {
            note('look', picture);
            if (phone.unreadable) throw new Error('decode failed');
            return phone.scores;
          },
          delete: () => note('free')
        };
      }
    }
  },
  'react-native-executorch-bare-resource-fetcher': {
    BareResourceFetcher: {
      fetch: async (_onProgress, ...sources) => ({
        paths: sources.map(source => source.replace('file://', '')),
        wasDownloaded: sources.map(() => false)
      }),
      // There is no folder on a phone that never downloaded a voice.
      listDownloadedFiles: async () => {
        throw new Error('ENOENT');
      },
      readAsString: async () => ''
    }
  }
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

beforeEach(() => {
  phone = { identity: { os: 'android', socModel: 'SM8635' }, calls: [], scores: { NSFW: 0.02, SFW: 0.98 } };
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
    assert.deepEqual(did('look'), [['file:///pictures/a.png']]);
    assert.deepEqual(did('load'), [
      [
        'file:///app/safety.pte',
        {
          labelMap: { NSFW: 0, SFW: 1 },
          preprocessorConfig: { normMean: [0.5, 0.5, 0.5], normStd: [0.5, 0.5, 0.5] }
        }
      ]
    ]);
  });

test('the model stays for the next picture, and unload gives its memory back', async () => {
  await look();
  await look({ input: { image: 'file:///pictures/b.png' } });
  assert.deepEqual(did('look')[1], ['file:///pictures/b.png']);
  assert.equal(did('load').length, 1);
  await sdk.unload('label');
  assert.equal(did('free').length, 1);
});

for (const [name, fault, reason] of [
  ['will not load', { refuses: true }, /bad program/],
  ['cannot read the picture', { unreadable: true }, /decode failed/],
  ['leaves a label out', { scores: { SFW: 1 } }, /no score for NSFW/],
  ['gives a score that is no number', { scores: { NSFW: NaN, SFW: 1 } }, /no score for NSFW/]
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
