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

/** The wait for memory runs on this clock, so no test takes seconds. */
let clock = 1_800_000_000_000;
Date.now = () => clock;
globalThis.setTimeout = (done, ms) => {
  clock += ms;
  queueMicrotask(done);
};

/** An app holding these models on a phone with this much memory. `back`: what each gives back when it goes. `later`:
 *  what the system hands back that many ms from now, from work that is over. */
function app({ totalMB, freeMB, kernelMB = freeMB, held = [], back = {}, mode = 'balanced', stuck = [], later }) {
  const due = later && clock + later.ms;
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
    refresh: async () => {
      if (!later || clock < due) return;
      now.system += later.mb;
      now.kernel += later.mb;
      later = undefined;
    }
  };
}
const NORD5 = { totalMB: 11297, freeMB: 4048 };
const text = (sizeMB, more = {}) => ({ key: 'text', type: 'text', sizeMB, ...more });

test('a chat model that is read from its file when a copy does not fit is never refused here: at worst every other goes', async () => {
  const held = [
    { key: 'whisper', type: 'whisper', sizeMB: 500 },
    { key: 'text', type: 'text', sizeMB: 2000, modelId: 'old' },
    { key: 'tts', type: 'tts', sizeMB: 300, pinned: true }
  ];
  const phone = app({ totalMB: 7680, freeMB: 3000, held });
  const refused = await makeRoom(text(9000, { modelId: 'new' }), phone);
  assert.deepEqual([refused.fits, refused.evicted], [false, []]);
  const asked = [];
  const refusedAtLoad = async backMB => void asked.push(backMB);
  const made = await makeRoom(text(9000, { modelId: 'new', refusedAtLoad, prefersCopy: true }), phone);
  assert.deepEqual([made.fits, made.evicted], [true, ['whisper']]);
  assert.deepEqual(asked, [2500], 'what is idle and the model it replaces come back, not the one in use');
});

test('an iPhone chat model over the limit is refused before anything goes, whatever its load would say', async () => {
  os = 'ios';
  const asked = [];
  const refusedAtLoad = async backMB => void asked.push(backMB);
  const held = [
    { key: 'whisper', type: 'whisper', sizeMB: 500 },
    { key: 'image', type: 'image', sizeMB: 2000 }
  ];
  const phone = app({ totalMB: 7680, freeMB: 3000, held });
  const refused = await makeRoom(text(9000, { refusedAtLoad }), phone);
  assert.deepEqual([refused.fits, refused.evicted, asked], [false, [], []]);
  assert.equal(phone.models.length, 2);
  const made = await makeRoom(text(4000, { refusedAtLoad }), phone);
  assert.deepEqual([made.fits, made.evicted], [true, ['whisper', 'image']], 'one that fits alone still gets its room');
  os = 'android';
});

test('nothing goes for a chat model its load would refuse even then', async () => {
  os = 'ios';
  const phone = app({ totalMB: 7680, freeMB: 3000, held: [{ key: 'whisper', type: 'whisper', sizeMB: 500 }] });
  const need = text(4400, { refusedAtLoad: async () => 'it needs 9 GB' });
  const refused = await makeRoom(need, phone);
  assert.deepEqual([refused.fits, refused.evicted, refused.why], [false, [], 'it needs 9 GB']);
  assert.deepEqual(
    phone.models.map(({ key }) => key),
    ['whisper']
  );
  assert.deepEqual((await makeRoom(need, phone, { force: true })).evicted, ['whisper'], 'the person loads it anyway');
  os = 'android';
});

test('when what the plan frees is too little for the load, everything idle goes, and only on its yes', async () => {
  const held = [
    { key: 'whisper', type: 'whisper', sizeMB: 500 },
    { key: 'tts', type: 'tts', sizeMB: 300 }
  ];
  const at = { totalMB: 12288, freeMB: 9000, held };
  const asked = [];
  const needs = mb => async backMB => (asked.push(backMB), backMB >= mb ? undefined : 'too big');
  assert.deepEqual((await makeRoom(text(2000, { refusedAtLoad: needs(0) }), app(at))).evicted, [], 'room as it is');
  const made = await makeRoom(text(2000, { refusedAtLoad: needs(700) }), app(at));
  assert.deepEqual([made.fits, made.evicted.sort()], [true, ['tts', 'whisper']]);
  const refused = await makeRoom(text(2000, { refusedAtLoad: needs(900) }), app(at));
  assert.deepEqual([refused.fits, refused.evicted, refused.why], [false, [], 'too big']);
  assert.deepEqual(asked, [0, 0, 800, 0, 800]);
});

test('one that prefers a copy takes the room for it when the others can give it', async () => {
  const held = [{ key: 'whisper', type: 'whisper', sizeMB: 800 }];
  const copy = text(3000, { refusedAtLoad: async () => undefined, prefersCopy: true });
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

test('a clip a little short with nothing left to unload waits a few seconds for memory on its way back', async () => {
  const android = { key: 'video', type: 'video', sizeMB: 5126, dirtyMemory: true, unloadsOthers: true };
  const at = { totalMB: 11297, freeMB: 5500 };
  const short = await makeRoom(android, app(at));
  const missing = android.sizeMB - short.budgetMB;
  assert.ok(missing > 0 && missing < 1024, `${missing} MB short`);

  for (const [name, clip] of [
    ['android', android],
    ['ios', { ...android, sizeMB: 5500, unloadsOthers: false, runsAlone: true }]
  ]) {
    os = name;
    const from = clock;
    assert.equal((await makeRoom(clip, app({ ...at, later: { ms: 2000, mb: 700 } }))).fits, true, name);
    assert.ok(clock - from < 3000, 'no longer than it needs');

    const never = clock;
    assert.equal((await makeRoom(clip, app(at))).fits, false, `${name}: a phone that stays short says so`);
    assert.ok(clock - never <= 5500, 'within seconds');

    const far = clock;
    assert.equal((await makeRoom(clip, app({ ...at, freeMB: 3000, later: { ms: 2000, mb: 700 } }))).fits, false);
    assert.equal(clock, far, `${name}: one far short is told at once`);
  }
  os = 'android';
});

test('a near miss never counts the memory of a model in use as free', async () => {
  const clip = { key: 'video', type: 'video', sizeMB: 5126, dirtyMemory: true, unloadsOthers: true };
  const held = [{ key: 'text', type: 'text', sizeMB: 2000, pinned: true }];
  assert.equal((await makeRoom(clip, app({ totalMB: 15000, freeMB: 4500, held }))).fits, false);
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

test('a chat model counts by its header, and by its file with room for the chip when that says nothing', () => {
  const GB = 1024 ** 3;
  const model = { engine: 'llama', bytes: 4 * GB, context: 4096, batch: 512, chip: 'cpu' };
  assert.equal(chatMemoryMB(model), 6 * 1024);
  for (const chip of ['opencl', 'hexagon', 'metal'])
    assert.equal(chatMemoryMB({ ...model, chip }), Math.ceil(8.8 * 1024), chip);
  const header = {
    'general.architecture': 'qwen3',
    'qwen3.block_count': 36,
    'qwen3.attention.head_count': 32,
    'qwen3.attention.head_count_kv': 8,
    'qwen3.embedding_length': 4096
  };
  const exact = chatMemoryMB({ ...model, header });
  assert.ok(exact > 4.4 * 1024 && exact < 6 * 1024, `${exact}`);
  assert.equal(chatMemoryMB({ ...model, header, kvCache: 'f16' }), exact, 'full precision when nobody says');
  assert.ok(chatMemoryMB({ ...model, header, kvCache: 'q8_0' }) < exact);
});
