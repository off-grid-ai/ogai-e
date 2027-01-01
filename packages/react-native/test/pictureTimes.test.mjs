// Pictures that stable-diffusion.cpp draws on a phone's processor. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { sdCpuPictureMinutes, sdPicturesOnCpu } = createRequire(import.meta.url)('../lib/media/pictureTimes.js');

const GB = 1024 ** 3;

test('only a Qualcomm phone draws them on the processor alone', () => {
  assert.equal(sdPicturesOnCpu({ os: 'android', socModel: 'SM8635' }), true);
  assert.equal(sdPicturesOnCpu({ os: 'android', socModel: 'Tensor G5' }), false);
  assert.equal(sdPicturesOnCpu({ os: 'ios', machine: 'iPhone18,2' }), false);
});

test('the measured picture took 26 minutes, and one without guidance is half the work a step', () => {
  assert.equal(sdCpuPictureMinutes(2.67 * GB, 10, 2), 26);
  assert.equal(sdCpuPictureMinutes(2.67 * GB, 10, 1), 16);
  assert.equal(sdCpuPictureMinutes(0, 0, 1), 7);
});
