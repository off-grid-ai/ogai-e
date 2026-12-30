import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickModels } from '../dist/index.mjs';

const GB = 1e9;
const photos = { reads: ['image'] };
const small = {
  id: 'small-1b',
  types: ['chat'],
  params: 1,
  score: 140,
  trending: 5,
  files: [
    { format: 'gguf', bytes: 0.8 * GB, ...photos },
    { format: 'mlx', bytes: 0.7 * GB, ...photos }
  ]
};
const good = {
  id: 'good-4b',
  types: ['chat'],
  params: 4,
  score: 230,
  trending: 1,
  files: [
    { format: 'gguf', bytes: 3 * GB, ...photos },
    { format: 'mlx', bytes: 2.6 * GB }
  ]
};
const textOnly = {
  id: 'text-7b',
  types: ['chat'],
  params: 7,
  score: 256,
  trending: 9,
  files: [{ format: 'gguf', bytes: 4 * GB }]
};
const huge = {
  id: 'huge-30b',
  types: ['chat'],
  params: 30,
  score: 300,
  files: [{ format: 'gguf', bytes: 20 * GB, ...photos }]
};
const voice = { id: 'voice', types: ['tts'], params: 0.08, score: 1062, files: [{ format: 'onnx', bytes: 0.3 * GB }] };
const all = [small, good, textOnly, huge, voice];
const phone = {
  inventory: {
    deviceClass: 'iphone',
    devices: [
      { device: 'metal', usable: true, memoryBytes: 6 * GB },
      { device: 'cpu', usable: true, memoryBytes: 6 * GB }
    ]
  },
  capabilities: [
    { runtime: 'llama.cpp', types: ['chat'], formats: ['gguf'], devices: ['metal', 'cpu'] },
    { runtime: 'mlx', types: ['chat'], formats: ['mlx'], devices: ['metal'] },
    { runtime: 'sherpa-onnx', types: ['tts'], formats: ['onnx'], devices: ['cpu'] }
  ]
};
const ids = picks => picks.map(pick => pick.model.id);

test('smartest follows the published score, among what the machine has room for', () => {
  assert.deepEqual(ids(pickModels(all, { type: 'chat', want: 'smartest' }, phone)), ['text-7b', 'good-4b', 'small-1b']);
});

test('a pick that must see photos never comes back text only, model or copy', () => {
  const picks = pickModels(all, { type: 'chat', want: 'smartest', reads: ['image'] }, phone);
  assert.deepEqual(ids(picks), ['good-4b', 'small-1b']);
  assert.equal(picks[0].file.format, 'gguf');
});

test('each pick comes with the engine that is fastest on this machine', () => {
  const [pick] = pickModels([small], { type: 'chat', want: 'fastest' }, phone);
  assert.equal(pick.step.runtime, 'mlx');
  assert.equal(pick.file.format, 'mlx');
});

test('smallest, trending and a size range', () => {
  assert.equal(ids(pickModels(all, { type: 'chat', want: 'smallest' }, phone))[0], 'small-1b');
  assert.equal(ids(pickModels(all, { type: 'chat', want: 'trending' }, phone))[0], 'text-7b');
  assert.deepEqual(ids(pickModels(all, { type: 'chat', want: 'trending', minParams: 3, maxParams: 5 }, phone)), [
    'good-4b'
  ]);
});

test('the same call picks a voice', () => {
  const [pick] = pickModels(all, { type: 'tts', want: 'smartest' }, phone);
  assert.equal(pick.model.id, 'voice');
  assert.equal(pick.step.runtime, 'sherpa-onnx');
});
