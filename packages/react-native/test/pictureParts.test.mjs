// Which files a picture model in a folder must have. Runs in Node against the built package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { missingPictureFiles } = require('../lib/media/pictureParts.js');
const { LITERT_LM_VERSION } = require('../lib/litertNpu.js');

const of = names => names.map(name => ({ name, size: 10 }));
const ALWAYS = ['pos_emb.bin', 'token_emb.bin', 'tokenizer.json'];
const MNN = [...ALWAYS, ...['unet', 'vae_decoder', 'clip_v2'].flatMap(part => [`${part}.mnn`, `${part}.mnn.weight`])];
const QNN = [...ALWAYS, 'unet.bin', 'vae_decoder.bin', 'clip_v2.mnn'];
const without = (names, gone) => of(names.filter(name => name !== gone));

test('a whole folder misses nothing', () => {
  assert.deepEqual(missingPictureFiles(of(MNN), 'mnn'), []);
  assert.deepEqual(
    missingPictureFiles(of(QNN), 'qnn'),
    [],
    "a Snapdragon folder's text part carries its weights inside"
  );
  assert.deepEqual(missingPictureFiles([...without(QNN, 'clip_v2.mnn'), ...of(['clip.bin'])], 'qnn'), []);
});

test('each file the engine opens is missed by name', () => {
  for (const gone of MNN) assert.deepEqual(missingPictureFiles(without(MNN, gone), 'mnn'), [gone]);
  for (const gone of QNN) assert.deepEqual(missingPictureFiles(without(QNN, gone), 'qnn'), [gone]);
});

test('an empty file is a missing one, and an encoder needs its weights too', () => {
  const cut = of(MNN).map(file => (file.name === 'unet.mnn.weight' ? { ...file, size: 0 } : file));
  assert.deepEqual(missingPictureFiles(cut, 'mnn'), ['unet.mnn.weight']);
  assert.deepEqual(missingPictureFiles(of([...MNN, 'vae_encoder.mnn']), 'mnn'), ['vae_encoder.mnn.weight']);
  assert.deepEqual(missingPictureFiles([...without(MNN, 'clip_v2.mnn'), ...of(['clip.bin'])], 'mnn'), ['clip_v2.mnn']);
});

test('the LiteRT-LM named to an app is the one this package installs', () => {
  const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  assert.ok(read('android/build.gradle').includes(`litertlm-android:${LITERT_LM_VERSION}"`));
  assert.ok(read('ogai-react-native.podspec').includes(`VERSION = "${LITERT_LM_VERSION}"`));
});
