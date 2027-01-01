// Whether a model writes ahead, and which files help it. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { writesAhead, draftHeadFor, draftingFor } = require('../lib/drafting.js');
const { clipChip } = require('../lib/media/chips.js');
const { clipsInTime, turboClipMinutes } = require('../lib/media/clipTimes.js');
const { phoneChipsSpeedUp } = require('../lib/chips.js');

const qwen = { 'general.architecture': 'qwen35', 'qwen35.embedding_length': 2048, 'qwen35.nextn_predict_layers': 1 };
const plain = { 'general.architecture': 'llama', 'llama.embedding_length': 2048 };

test('a model writes ahead when its header counts layers for it, by any family name', () => {
  assert.equal(writesAhead(qwen), true);
  assert.equal(writesAhead({ 'deepseek2.mtp_layers': '1' }), true);
  assert.equal(writesAhead({ ...qwen, 'qwen35.nextn_predict_layers': 0 }), false);
  for (const none of [plain, {}, null, undefined]) assert.equal(writesAhead(none), false);
});

test('a draft head belongs to a model of the size it reads', () => {
  const head = { 'general.architecture': 'dflash', 'dflash.target_hidden_size': 2048, 'dflash.embedding_length': 512 };
  assert.equal(draftHeadFor(plain, head), 'dflash');
  assert.equal(draftHeadFor(plain, { 'general.architecture': 'eagle3', 'eagle3.embedding_length': 2048 }), 'eagle3');
  assert.equal(draftHeadFor({ ...plain, 'llama.embedding_length': 4096 }, head), undefined);
  assert.equal(draftHeadFor(null, head), undefined);
  assert.equal(draftHeadFor(plain, plain), undefined, 'a model is no head');
});

test('a load writes ahead only the way the model can', () => {
  assert.deepEqual(draftingFor({ mode: 'ngram', header: null }), { kind: 'ngram', max: 3 });
  assert.deepEqual(draftingFor({ mode: 'mtp', header: qwen, max: 2 }), { kind: 'mtp', max: 2 });
  assert.equal(draftingFor({ mode: 'mtp', header: plain }), undefined);
  assert.deepEqual(draftingFor({ mode: 'mtp', header: plain, mtpHead: '/m/mtp.gguf' }), {
    kind: 'mtp',
    max: 3,
    model: '/m/mtp.gguf'
  });
  assert.equal(draftingFor({ mode: 'head', header: qwen }), undefined);
  assert.deepEqual(draftingFor({ mode: 'head', header: qwen, head: { kind: 'eagle3', path: '/m/e.gguf' } }), {
    kind: 'eagle3',
    max: 3,
    model: '/m/e.gguf'
  });
});

test("the phone's chips speed up Q4_0 and Q8_0 only", () => {
  assert.deepEqual(['Q4_0', 'q8_0', 'Q4_K_M', 'Q4', '', null, undefined].map(phoneChipsSpeedUp), [
    true,
    true,
    false,
    false,
    false,
    false,
    false
  ]);
});

test('where a clip is drawn', () => {
  const on = (socModel, openCl = false, model = 'Wan2.1') => clipChip(model, { os: 'android', socModel }, openCl);
  assert.equal(clipChip('Wan2.1', { os: 'ios' }, false), 'metal');
  assert.deepEqual(
    [on('SM8450'), on('MT6989', true), on('s5e9945'), on('Tensor G4')],
    ['opencl', 'opencl', 'vulkan', 'cpu']
  );
  assert.equal(on('Tensor G4', false, 'LTX'), 'vulkan');
});

test('how long a clip takes, on the chips it was timed on', () => {
  const chip = socModel => ({ os: 'android', socModel });
  assert.deepEqual(
    ['SM8750-AC', 'SM8650', 'Tensor G5', 'SM7450'].map(name => clipsInTime(chip(name))),
    ['all', 'turbo', 'turbo', undefined]
  );
  const usual = { width: 960, height: 544, frames: 17, steps: 4 };
  assert.equal(turboClipMinutes(usual, chip('SM8635')), 10);
  assert.ok(turboClipMinutes({ ...usual, frames: 121 }, chip('SM8635')) > 100);
  assert.equal(turboClipMinutes(usual, chip('SM7450')), undefined);
  assert.equal(turboClipMinutes(usual, { os: 'ios' }), undefined);
});
