import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardKeepsAll, pictureEdits, pictureFamily, planPicture, tooBigToDraw } from '../dist/index.mjs';

const plan = (input, file, saved) => {
  const read = planPicture({ prompt: 'a boat', ...input }, file, saved);
  if (!read.ok) throw new Error(read.error);
  return read.value;
};
const drawnWith = file => {
  const { width, height, steps, guidance, sampler, scheduler } = plan({}, file);
  return [`${width}x${height}`, steps, guidance, sampler, scheduler];
};

test('each family draws with the settings it draws best with', () => {
  for (const [file, ...settings] of [
    ['qwen_image_2.1-Q4_K.gguf', '1024x1024', 40, 6, 'euler', undefined],
    ['qwen_image_2.1-turbo-Q4_K.gguf', '1024x1024', 8, 1, 'euler', undefined],
    ['z_image_turbo-Q4_K.gguf', '768x768', 8, 1, 'euler', undefined],
    ['flux-2-klein-4b-Q8_0.gguf', '1024x1024', 4, 1, 'euler', undefined],
    ['flux-3-image-klein-Q4_K.gguf', '1024x1024', 16, 1, 'euler', undefined],
    ['sdxl-turbo.safetensors', '512x512', 4, 1, 'euler', 'sgm_uniform'],
    ['dreamshaper-xl-v2-turbo-Q8_0.gguf', '512x512', 10, 2, 'dpm++2m', 'karras'],
    ['realvisxl-v5.0-lightning-Q8_0.gguf', '512x512', 10, 2, 'dpm++2m', 'karras'],
    ['juggernaut-xl-v9-Q8_0.gguf', '1024x1024', 28, 7, 'dpm++2m', 'discrete'],
    ['v1-5-pruned.safetensors', '512x512', 28, 7, 'dpm++2m', 'discrete']
  ])
    assert.deepEqual(drawnWith(file), settings, file);
});

test('the file names the family, not the folder it is in', () => {
  assert.equal(pictureFamily('/models/turbo/z-image/juggernaut-xl.gguf'), 'checkpoint');
  assert.deepEqual(drawnWith('C:\\models\\turbo\\juggernaut-xl.gguf').slice(0, 2), ['1024x1024', 28]);
  assert.equal(pictureFamily('org/repo:z_image_turbo.gguf'), 'z-image');
});

test('what you ask for wins, then what was saved with the model', () => {
  const saved = { steps: 20, width: 640 };
  const own = plan({ steps: 6 }, 'juggernaut-xl.gguf', saved);
  assert.deepEqual([own.steps, own.width, own.height, own.guidance], [6, 640, 1024, 7]);
  assert.equal(plan({ size: '512x768' }, 'juggernaut-xl.gguf', saved).height, 768);
});

test('0 is a choice: no guidance, and no change to the picture you start from', () => {
  assert.equal(plan({ guidance: 0 }, 'juggernaut-xl.gguf').guidance, 0);
  assert.equal(plan({ image: 'aa', strength: 0 }, 'juggernaut-xl.gguf').start.strength, 0);
  assert.equal(plan({ guidance: '' }, 'juggernaut-xl.gguf').guidance, 7);
});

test('a model that reads several pictures takes them all, one that starts from one takes one', () => {
  assert.equal(pictureEdits('qwen_image_2.1.gguf'), 'references');
  assert.throws(() => plan({ input_references: Array(5).fill('aa') }, 'qwen_image_2.1.gguf'), /at most 4/);
  assert.throws(() => plan({ input_references: ['aa', 'bb'] }, 'juggernaut-xl.gguf'), /uses one picture/);
  assert.throws(() => plan({ image: 'aa' }, 'z_image_turbo.gguf'), /new pictures only/);
  assert.throws(() => plan({ image: 'https://example.com/a.png' }, 'juggernaut-xl.gguf'), /data: address/);
  assert.deepEqual(plan({ image: 'aa' }, 'juggernaut-xl.gguf').start, { image: 'aa', strength: 0.75 });
});

test('a request that makes no sense is refused in words', () => {
  for (const [input, says] of [
    [{ prompt: ' ' }, /Describe the picture/],
    [{ size: 'big' }, /512x512/],
    [{ n: 9 }, /1 to 8/],
    [{ seed: 1.5 }, /whole number/],
    [{ image: 'aa', strength: 2 }, /0 to 1/],
    [{ loras: ['ink'] }, /"path", "weight"/]
  ])
    assert.throws(() => plan(input, 'juggernaut-xl.gguf'), says);
});

test('a model is refused when it would leave the computer no memory', () => {
  assert.equal(tooBigToDraw(4e9, 16e9), undefined);
  assert.match(tooBigToDraw(12e9, 16e9), /16.8 GB.*16 GB/);
  assert.equal(tooBigToDraw(4e9, 10e9), undefined, 'a small computer keeps less back');
});

test('a model stays whole on a card only when there is clear room', () => {
  assert.equal(cardKeepsAll(10e9, 16e9), true);
  assert.equal(cardKeepsAll(10e9, 14e9), false);
  assert.equal(cardKeepsAll(10e9, undefined), false);
});
