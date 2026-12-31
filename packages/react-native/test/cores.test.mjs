// How many threads a phone gets, on the core speeds real phones report. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { threadsFor } = createRequire(import.meta.url)('../lib/cores.js');
const cores = groups => groups.flatMap(([count, speed]) => Array(count).fill(speed));

test('threads from what the kernel says each core can do', () => {
  const threads = (...groups) => threadsFor(cores(groups), 'cpu_capacity');
  assert.equal(threads([3, 380], [4, 873], [1, 1024]), 4, 'OnePlus CPH2707');
  assert.equal(threads([6, 765], [2, 1024]), 6, 'Snapdragon 8 Elite: it ran on two');
  assert.equal(threads([2, 369], [3, 897], [2, 842], [1, 1024]), 5, 'Snapdragon 8 Gen 3: six wrote a fifth slower');
  assert.equal(threads([4, 188], [3, 731], [1, 1024]), 4, 'Tensor G4: it ran on six');
  assert.equal(threads([4, 182], [4, 725], [1, 1024]), 5, 'Tensor G3: it ran on seven');
  assert.equal(threads([2, 207], [5, 824], [1, 1024]), 5, 'Tensor G5');
  assert.equal(threads([2, 627], [4, 800], [1, 1024]), 5, 'Tensor G6, the Pixel 11: it ran on six');
  assert.equal(threads([4, 450], [3, 871], [1, 1024]), 6, 'Dimensity 9300+: it ran on three');
  assert.equal(threads([6, 233], [2, 1024]), 2, 'Dimensity 7030');
  assert.equal(threads([4, 322], [4, 1024]), 4, 'Exynos 1480');
  assert.equal(threads([4, 241], [3, 917], [1, 1024]), 3, 'Dimensity 8020');
  assert.equal(threads(), 0, 'nothing read');
});

test('threads from the top speeds, on a kernel that says no more', () => {
  const threads = (...groups) => threadsFor(cores(groups), 'cpuinfo_max_freq');
  assert.equal(threads([6, 3532800], [2, 4320000]), 6, 'Snapdragon 8 Elite');
  assert.equal(threads([2, 2265600], [2, 2956800], [3, 3148800], [1, 3302400]), 5, 'Snapdragon 8 Gen 3');
  assert.equal(threads([4, 1900800], [3, 2400000], [1, 2630400]), 3, 'Snapdragon 7 Gen 3');
  assert.equal(threads([4, 1800000], [4, 2800000]), 4);
  assert.equal(threads([8, 2000000]), 8, 'cores that are all the same all work');
});
