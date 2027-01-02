// What models took, and what iOS still counts once they are gone, in the numbers of an iPhone 17 Pro Max (2 Jan 2027).
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const GB = 1024 ** 3;
const phone = { os: 'ios', free: 0, pages: undefined };
const Platform = {
  get OS() {
    return phone.os;
  }
};
const memory = async () => ({
  availableBytes: phone.free * GB,
  phoneAvailableBytes: phone.pages && phone.pages * GB,
  totalBytes: 12 * GB
});
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'react-native') return { Platform, NativeModules: { OgaiDevice: { memory } } };
  return load.call(this, id, ...rest);
};
const require = createRequire(import.meta.url);
let sdk;
beforeEach(() => {
  delete require.cache[require.resolve('../lib/freeMemory.js')];
  sdk = require('../lib/freeMemory.js');
  Object.assign(phone, { os: 'ios', free: 5.5, pages: undefined });
});
const sets = free => async () => {
  phone.free = free;
};
const puts = (type, free) => sdk.measureLoad(type, sets(free));
const lets = (type, free, keepsFreed = false) => sdk.measureRelease(type, keepsFreed, sets(free));
const usable = async () => Number(((await sdk.memoryNow()).available / GB).toFixed(2));
const took = type => Number((sdk.tookOf(type) / GB).toFixed(2));

test('a LiteRT model counts for what its load took, and that is free again once it is gone', async () => {
  await puts('chat', 2.3);
  assert.equal(took('chat'), 3.2);
  await lets('chat', 4.3, true);
  assert.equal(await usable(), 5.5);
  assert.equal(sdk.tookOf('chat'), undefined);
});

test('never more than the whole phone can hand out', async () => {
  phone.pages = 4.1;
  await puts('chat', 2.3);
  await lets('chat', 4.3, true);
  assert.equal(await usable(), 4.1);
});

test('what comes back by itself counts once', async () => {
  await puts('chat', 2.3);
  await lets('chat', 4.3, true);
  phone.free = 5;
  assert.equal(await usable(), 5.5);
  phone.free = 4.6;
  assert.equal(await usable(), 5.1, 'memory in use since then is not free');
});

test('the same model loaded again and again never adds up to more than there was', async () => {
  for (let round = 0; round < 3; round += 1) {
    await puts('chat', 2.3);
    assert.equal(took('chat'), 3.2);
    await lets('chat', 4.3, true);
    assert.equal(await usable(), 5.5);
  }
});

test('a clip has what was held back, and leaves it for the next one', async () => {
  await puts('chat', 2.3);
  await lets('chat', 4.3, true);
  await puts('video', 4.3);
  assert.equal(sdk.tookOf('video'), undefined);
  phone.free = 0.8;
  await lets('video', 4.3);
  assert.equal(await usable(), 5.5);
});

test('a voice that loads into held back memory gives that back too, and no more', async () => {
  await puts('chat', 2.3);
  await lets('chat', 4.3, true);
  await puts('tts', 4.1);
  assert.equal(await usable(), 4.1, 'while it is loaded, nothing is promised twice');
  await lets('tts', 4.3);
  assert.equal(await usable(), 5.5);
});

test('a voice that was there first gives back its own, beside what is held back', async () => {
  await puts('tts', 5.2);
  await puts('chat', 2);
  await lets('chat', 4, true);
  assert.equal(await usable(), 5.2);
  await lets('tts', 4.3);
  assert.equal(await usable(), 5.5);
});

test('a voice that loaded beside the chat model gives back its own, not what the chat model left', async () => {
  await puts('chat', 2.3);
  await puts('tts', 2);
  await lets('chat', 4, true);
  await lets('tts', 4.3);
  assert.equal(await usable(), 5.5);
});

test('what comes back with a voice, on top of its own, was held back', async () => {
  await puts('chat', 2.3);
  await puts('tts', 2);
  await lets('chat', 4, true);
  await lets('tts', 5);
  assert.equal(await usable(), 5.5);
});

test('memory an engine is not known to have freed never counts as free', async () => {
  await puts('chat', 2.3);
  await lets('chat', 4.3, false);
  assert.equal(await usable(), 4.3);
});

test('a model that did not go gives nothing back, and says so', async () => {
  await puts('chat', 2.3);
  await assert.rejects(
    sdk.measureRelease('chat', true, async () => {
      throw new Error('busy');
    }),
    /busy/
  );
  assert.equal(await usable(), 2.3);
  assert.equal(took('chat'), 3.2, 'it still takes it');
});

test('memory the app took itself is not held back by a model', async () => {
  await puts('chat', 2.3);
  phone.free = 2;
  await lets('chat', 4, true);
  assert.equal(await usable(), 5.2);
});

test('Android has one figure for the whole phone: nothing is measured there', async () => {
  phone.os = 'android';
  await puts('chat', 2.3);
  await lets('chat', 4.3, true);
  assert.equal(sdk.tookOf('chat'), undefined);
  assert.equal(await usable(), 4.3);
});
