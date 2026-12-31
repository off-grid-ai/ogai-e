import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fasterAnswers } from '../dist/index.mjs';

const GB = 1e9;
const MODEL = 'Qwen3.5-9B-Q4_K_M.gguf';
const mac = { device: 'metal', memory_bytes: 24 * 2 ** 30 };

test('a model that won on this chip gets its file and the setting it was timed with', () => {
  const faster = fasterAnswers(`/Users/me/models/${MODEL}`, mac);
  assert.equal(faster.kind, 'dflash');
  assert.equal(faster.max, 3);
  assert.match(faster.file.sha256, /^[0-9a-f]{64}$/);
  assert.match(faster.file.url, /\/resolve\/[0-9a-f]{40}\//, 'pinned to one revision');
});

test('each model is offered on the chip it won on', () => {
  const card = { device: 'cuda', memory_bytes: 12 * 2 ** 30 };
  assert.equal(fasterAnswers('Qwen3.5-4B-Q4_K_M.gguf', card).max, 3);
  assert.equal(
    fasterAnswers('Qwen3.5-4B-Q4_K_M.gguf', { ...card, memory_bytes: 8 * 2 ** 30 }),
    undefined,
    'an 8 GB card'
  );
  assert.equal(fasterAnswers('Qwen3.5-4B-Q4_K_M.gguf', mac), undefined, 'not timed on a Mac');
});

test('a Windows path and other letter case name the same file', () => {
  assert.ok(fasterAnswers(`C:\\models\\${MODEL.toUpperCase()}`, mac));
});

test('nothing is offered on a chip it was not shown to win on', () => {
  for (const device of ['cpu', 'cuda', 'vulkan', 'opencl', 'hexagon'])
    assert.equal(fasterAnswers(MODEL, { ...mac, device }), undefined, device);
});

test('nothing is offered for a model, or a size of one, that was not timed', () => {
  assert.equal(fasterAnswers('Qwen3.5-9B-Q8_0.gguf', mac), undefined);
  assert.equal(fasterAnswers('SomethingElse-7B-Q4_K_M.gguf', mac), undefined);
});

test('nothing is offered when both files do not fit in memory with room for other apps', () => {
  assert.equal(fasterAnswers(MODEL, { ...mac, memory_bytes: 16 * 2 ** 30 }), undefined);
});

test('a full disk stops the download, unless the file is there already', () => {
  const full = { ...mac, free_disk_bytes: 1 * GB };
  assert.equal(fasterAnswers(MODEL, full), undefined);
  assert.ok(fasterAnswers(MODEL, { ...full, has_file: true }));
  assert.ok(fasterAnswers(MODEL, { ...mac, free_disk_bytes: 50 * GB }));
});
