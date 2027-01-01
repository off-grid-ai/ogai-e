// What a picture model takes in memory, on the phones it was measured on. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const Platform = { OS: 'android', Version: 35 };
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'react-native' ? { Platform, NativeModules: {} } : load.call(this, id, ...rest);
};
const { pictureMemory, gpuHasRoomToDraw } = createRequire(import.meta.url)('../lib/media/pictureMemory.js');

const MB = 1024 ** 2;
const on = (OS, Version, totalGB) => {
  Object.assign(Platform, { OS, Version });
  return model => pictureMemory(model, totalGB * 1024);
};
const need = model => Math.round(model.needMB);

test('by its files: the GPU and Android take 2.5 times, the Neural Engine 1.8, stable-diffusion.cpp 1.3', () => {
  const model = { bytes: 1000 * MB };
  assert.equal(need(on('android', 35, 12)(model)), 2500);
  assert.equal(need(on('android', 35, 12)({ ...model, runtime: 'sd.cpp' })), 1300);
  assert.equal(need(on('ios', '26.0', 7.4)(model)), 2500, 'iOS 26 with room for the GPU');
  assert.equal(need(on('ios', '26.0', 5.6)(model)), 1800, 'too small for the GPU');
  assert.equal(need(on('ios', '18.0', 7.4)(model)), 1800, 'before iOS 26 the Neural Engine draws');
});

test('our Core ML models count as they were measured, on the chip that draws them', () => {
  const sd15 = { id: 'apple/coreml-stable-diffusion-v1-5-palettized', bytes: 1000 * MB, runtime: 'coreml' };
  const sd21 = { ...sd15, id: 'apple/coreml-stable-diffusion-2-1-base-palettized' };
  const small = on('ios', '18.0', 3.7);
  assert.deepEqual(small(sd15), { needMB: 1000, reserveMB: 0, slowerBuild: false });
  assert.deepEqual(small({ ...sd15, id: `${sd15.id}_original` }), { needMB: 1900, slowerBuild: true });
  const gpu = on('ios', '26.1', 7.4);
  assert.deepEqual([gpu(sd15).needMB, gpu(sd21).needMB], [2530, 2950]);
  assert.deepEqual(gpu({ ...sd15, id: `${sd15.id}_original` }), { needMB: 2500, slowerBuild: false });
  assert.equal(need(on('android', 35, 12)(sd15)), 2500, 'measured on iPhones only');
});

test('the GPU draws when three times the files are free beside what the phone keeps', () => {
  on('android', 35, 11);
  const phone = kernel => ({ totalMB: () => 11297, freeMB: () => ({ system: 0, kernel }) });
  assert.equal(gpuHasRoomToDraw(1255 * MB, phone(6000)), true);
  assert.equal(gpuHasRoomToDraw(1255 * MB, phone(3700)), false);
});
