// Room for a model beside the others, on the phones the rules came from. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

let os = 'android';
const Platform = {
  get OS() {
    return os;
  }
};
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'react-native') return { Platform, NativeModules: {} };
  if (id === '@ogai/llama.rn') return {};
  return load.call(this, id, ...rest);
};
const require = createRequire(import.meta.url);
const { makeRoom, modelLimitMB, fitsBesideOthers } = require('../lib/room.js');
const { chatMemoryMB } = require('../lib/memory.js');

/** An app holding these models on a phone with this much memory. `back`: what each gives back when it goes. */
function app({ totalMB, freeMB, kernelMB = freeMB, held = [], back = {}, mode = 'balanced', stuck = [] }) {
  const models = held.map(one => ({ lastUsedAt: 0, ...one }));
  const now = { system: freeMB, kernel: kernelMB };
  return {
    mode,
    models,
    held: () => models,
    unload: async key => {
      if (stuck.includes(key)) return false;
      const [gone] = models.splice(
        models.findIndex(one => one.key === key),
        1
      );
      now.system += back[key] ?? gone.sizeMB;
      now.kernel += back[key] ?? gone.sizeMB;
      return true;
    },
    freedAt: () => 0,
    totalMB: () => totalMB,
    freeMB: () => ({ ...now }),
    refresh: async () => {}
  };
}
const NORD5 = { totalMB: 11297, freeMB: 4048 };
const text = (sizeMB, more = {}) => ({ key: 'text', type: 'text', sizeMB, ...more });

test('a chat model checked at its load is never refused here: at worst every other model goes', async () => {
  os = 'ios';
  const phone = app({ totalMB: 7680, freeMB: 3000, held: [{ key: 'whisper', type: 'whisper', sizeMB: 500 }] });
  const refused = await makeRoom(text(9000), phone);
  assert.deepEqual([refused.fits, refused.evicted], [false, []]);
  const made = await makeRoom(text(9000, { checkedAtLoad: true }), phone);
  assert.deepEqual([made.fits, made.evicted], [true, ['whisper']]);
  os = 'android';
});

test('one that prefers a copy takes the room for it when the others can give it', async () => {
  const held = [{ key: 'whisper', type: 'whisper', sizeMB: 800 }];
  const copy = text(3000, { checkedAtLoad: true, prefersCopy: true });
  const at = { totalMB: 7475, freeMB: 3584, held };
  assert.deepEqual((await makeRoom(copy, app(at))).evicted, ['whisper']);
  assert.deepEqual((await makeRoom({ ...copy, startsMapped: true }, app(at))).evicted, [], 'read from its file');
});

test("a picture, and a model that asks for it, is judged on the kernel's own free memory", async () => {
  const gemma = text(5131, { dirtyMemory: true });
  assert.equal((await makeRoom(gemma, app({ ...NORD5, kernelMB: 6237 }))).fits, false);
  assert.equal((await makeRoom({ ...gemma, readsKernelMemory: true }, app({ ...NORD5, kernelMB: 6237 }))).fits, true);
  const picture = { key: 'image', type: 'image', sizeMB: 2373, dirtyMemory: true };
  assert.equal((await makeRoom(picture, app({ totalMB: 7373, freeMB: 3537, kernelMB: 2962 }))).fits, false);
});

test('the person forcing a load is never refused, and everything idle goes', async () => {
  const held = [
    { key: 'image', type: 'image', sizeMB: 1500 },
    { key: 'tts', type: 'tts', sizeMB: 300, pinned: true }
  ];
  const made = await makeRoom(text(20000, { dirtyMemory: true }), app({ ...NORD5, held }), { force: true });
  assert.deepEqual([made.fits, made.evicted], [true, ['image']]);
});

test('a model that would not let go stays counted, and the rest stay', async () => {
  const held = [
    { key: 'tts', type: 'tts', sizeMB: 300 },
    { key: 'image', type: 'image', sizeMB: 3000 }
  ];
  const made = await makeRoom(text(7000), app({ ...NORD5, held, stuck: ['tts'] }));
  assert.deepEqual([made.fits, made.evicted], [false, []]);
});

test('an iPhone clip is judged once the chat model is really gone', async () => {
  os = 'ios';
  const clip = { key: 'video', type: 'video', sizeMB: 4963, dirtyMemory: true, runsAlone: true };
  const held = [{ key: 'text', type: 'text', sizeMB: 4317 }];
  const at = { totalMB: 11469, freeMB: 2946, held };
  assert.equal((await makeRoom(clip, app({ ...at, back: { text: 2100 } }))).fits, true);
  const short = await makeRoom(clip, app({ ...at, back: { text: 1500 } }));
  assert.deepEqual([short.fits, short.evicted], [false, ['text']]);
  os = 'android';
});

test('an Android clip a few MB short starts once the others are gone', async () => {
  const clip = { key: 'video', type: 'video', sizeMB: 5126, dirtyMemory: true, unloadsOthers: true };
  const held = [{ key: 'text', type: 'text', sizeMB: 2000 }];
  const made = await makeRoom(clip, app({ totalMB: 11297, freeMB: 3606, held, back: { text: 2200 } }));
  assert.deepEqual([made.fits, made.evicted], [true, ['text']]);
});

test('the loading mode sets the share, and one model at a time means one', async () => {
  assert.equal(Math.round(modelLimitMB(8192)), 4915);
  assert.equal(Math.round(modelLimitMB(8192, 'aggressive')), 6144);
  assert.equal(modelLimitMB(1000), 0);
  const held = [{ key: 'image', type: 'image', sizeMB: 500 }];
  assert.deepEqual((await makeRoom(text(1000), app({ ...NORD5, held, mode: 'conservative' }))).evicted, ['image']);
  assert.equal(fitsBesideOthers(text(1000), app({ ...NORD5, held })), true);
  assert.equal(fitsBesideOthers(text(9000), app({ ...NORD5, held })), false);
});

test('a 4 GB chat model counts as about 5.5 GB on any chip, not by a guess for the GPU', () => {
  const GB = 1024 ** 3;
  const model = { engine: 'llama', bytes: 4 * GB, context: 4096, batch: 512, kvCache: 'q8_0' };
  const byFile = chatMemoryMB(model) / 1024;
  assert.ok(byFile > 5 && byFile < 6, `${byFile}`);
  const header = {
    'general.architecture': 'qwen3',
    'qwen3.block_count': 36,
    'qwen3.attention.head_count': 32,
    'qwen3.attention.head_count_kv': 8,
    'qwen3.embedding_length': 4096
  };
  const byHeader = chatMemoryMB({ ...model, header }) / 1024;
  assert.ok(byHeader > 4.4 && byHeader < 6, `${byHeader}`);
});
