import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFastestSettings, worthKeepingLoaded } from '../dist/index.mjs';

const CONTEXT = 32768;
const mac = totalRamGb => ({ gpu: 'Metal', totalRamGb, performanceCores: 4 });
const card = gpuMemoryGb => ({ gpu: 'CUDA', totalRamGb: 64, gpuMemoryGb, performanceCores: 8 });
const processor = { gpu: null, totalRamGb: 32, performanceCores: 6 };
const plain = { weightsGb: 3, hasMtpHead: false };
const ahead = { weightsGb: 6, hasMtpHead: true };
const big = { weightsGb: 18, hasMtpHead: true };
const mtp = { speculativeDecoding: 'mtp', speculativeDraftMax: 3 };
const off = { speculativeDecoding: 'off', speculativeDraftMax: 0 };

for (const [name, machine, model, expected] of [
  [
    'a small model on a Mac: llama.cpp places it and picks its threads',
    mac(32),
    plain,
    { gpuPlacement: 'auto', gpuLayers: 99, threads: 0, flashAttn: true, kvCacheType: 'f16', ...off }
  ],
  ['a model with a head that fits on a Mac writes ahead', mac(32), ahead, mtp],
  ['one with a head that spills off a 12 GB card does not', card(12), big, off],
  ['the same one on a 32 GB card does', card(32), big, mtp],
  ['memory that is not known never counts as enough', card(null), ahead, off],
  ['a processor shares no graphics memory with the head', processor, ahead, { gpuLayers: 0, threads: 6, ...mtp }],
  ['the processor uses its fast cores', processor, plain, { gpuLayers: 0, threads: 6, ...off }],
  [
    'the model a person picked to draft with is kept',
    mac(32),
    { ...ahead, own: { mode: 'dflash', draftMax: 8 } },
    { speculativeDecoding: 'dflash', speculativeDraftMax: 8 }
  ],
  ['a conversation too long for 16 GB is kept at half the size', mac(16), ahead, { kvCacheType: 'q8_0' }],
  ['and smaller again with less', { ...processor, totalRamGb: 8 }, plain, { kvCacheType: 'q4_0' }]
])
  test(name, () => {
    const plan = planFastestSettings(machine, model, CONTEXT);
    assert.deepEqual({ ...plan, ...expected }, plan);
  });

test('fitting counts the weights, the conversation and the 1 GB llama.cpp keeps free', () => {
  // 6 GB of weights + 32.768 x 0.16 GB + 1 = 12.24 GB.
  const mode = gb => planFastestSettings(card(gb), ahead, CONTEXT).speculativeDecoding;
  assert.equal(mode(12.3), 'mtp');
  assert.equal(mode(12.2), 'off');
});

test('the more memory, the more kinds of model stay loaded', () => {
  assert.deepEqual(worthKeepingLoaded(8), []);
  assert.deepEqual(worthKeepingLoaded(16), ['stt', 'tts', 'embed']);
  assert.deepEqual(worthKeepingLoaded(32), ['image', 'stt', 'tts', 'embed']);
});
