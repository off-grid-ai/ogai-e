// What a clip needs on a graphics card, against what was measured on one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardHolds, wan22MemoryBytes } from '../dist/index.mjs';

const MIB = 2 ** 20;
/** Wan 2.2 5B, full and Turbo, each with its text encoder and decoder. */
const FULL = 3_116_380_512 + 3_497_596_768 + 1_409_400_960;
const TURBO = 3_121_191_648 + 3_497_596_768 + 1_409_400_960;

test('the memory told for a Wan 2.2 clip is what its card used', () => {
  const measured = [
    [FULL, 832, 480, 17, 18_368],
    [FULL, 1280, 704, 17, 31_306],
    [TURBO, 960, 544, 17, 21_536],
    [TURBO, 960, 544, 33, 22_272],
    [TURBO, 1280, 704, 33, 32_412]
  ];
  for (const [files, width, height, frames, peakMiB] of measured) {
    const told = wan22MemoryBytes(files, { width, height, frames });
    assert.ok(Math.abs(told - peakMiB * MIB) < 0.3e9, `${width}x${height}, ${frames} frames: ${told / MIB} MiB`);
  }
});

test('a 24 GB card saves memory for a clip it can not hold, and a 48 GB card keeps it whole', () => {
  const needed = wan22MemoryBytes(TURBO, { width: 1280, height: 704, frames: 33 });
  assert.equal(cardHolds(needed, 23e9), false);
  assert.equal(cardHolds(needed, 47e9), true);
  assert.equal(cardHolds(needed, undefined), false);
});
