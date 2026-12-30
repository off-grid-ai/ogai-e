// Speech features, through the real SDK and the real server; only the engine programs are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const STEP = 1280;

/** A 16 kHz mono WAV of so many 80 ms steps. */
function wav(steps) {
  const size = steps * STEP * 2;
  const file = Buffer.alloc(44 + size);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + size, 4);
  file.write('WAVEfmt ', 8);
  [16, 0x10001, 16_000, 32_000, 0x100002].forEach((value, i) => file.writeUInt32LE(value, 16 + 4 * i));
  file.write('data', 36);
  file.writeUInt32LE(size, 40);
  return file.toString('base64');
}

async function withSound(options, use, start = serve) {
  const engines = fakeEngines(options);
  const program = path.join(engines.dir, 'bin', 'ort-server', 'ort-server');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, '', { mode: 0o755 });
  fs.writeFileSync(path.join(path.dirname(program), 'chips.json'), JSON.stringify(['cuda', 'cpu']));
  const server = await start({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    chip: options.chips?.[0],
    log: () => {}
  });
  try {
    const ai = new Ogai({ baseURL: server.url });
    // The fake engine service reads no list, so it is told of the model as the real one reads it there.
    const list = path.join(engines.home, 'lemonade', 'config', 'user_models.json');
    const { openwakeword } = JSON.parse(fs.readFileSync(list, 'utf8'));
    const { labels, recipe, checkpoint } = openwakeword;
    await ai.pull('openwakeword', { labels, recipe, checkpoint });
    await use(ai, checkpoint);
  } finally {
    await server.stop();
  }
}

const hear = (ai, input, options) => ai.run({ type: 'embed', model: 'openwakeword', input, ...options });

test('a sound comes back as numbers for each 80 ms', () =>
  withSound({}, async (ai, checkpoint) => {
    assert.ok(fs.existsSync(checkpoint), 'the model ships with the package');
    assert.ok(fs.existsSync(path.join(path.dirname(checkpoint), 'melspectrogram.onnx')));
    const { vectors, ran_on } = await hear(ai, { audio: wav(3) });
    assert.deepEqual(vectors, [[2560], [5120], [7680]]);
    assert.equal(ran_on.runtime, 'onnxruntime');
    assert.equal(ran_on.device, 'cpu');
  }));

test('a microphone sent a piece at a time carries on under its name', () =>
  withSound({}, async ai => {
    await hear(ai, { audio: wav(2), stream: 'mic 1' });
    assert.deepEqual((await hear(ai, { audio: wav(1), stream: 'mic 1' })).vectors, [[7680]]);
    assert.deepEqual((await hear(ai, { audio: wav(1), stream: 'mic 2' })).vectors, [[2560]]);
    assert.deepEqual((await hear(ai, { audio: wav(1) })).vectors, [[2560]]);
  }));

test('it stays on the processor on a computer with a graphics card', () =>
  withSound({ chips: ['cuda', 'cpu'] }, async ai => {
    assert.equal((await hear(ai, { audio: wav(1) })).ran_on.device, 'cpu');
    await assert.rejects(hear(ai, { audio: wav(1) }, { device: 'cuda' }), /only runs on the processor/);
  }));

test('what it cannot hear is refused with the reason', () =>
  withSound({}, async ai => {
    await assert.rejects(hear(ai, { input: 'words' }), /send a recording/);
    await assert.rejects(hear(ai, { audio: wav(0) }), /empty/);
    await assert.rejects(hear(ai, { audio: wav(1), stream: '' }), /"stream" is a name/);
    await ai.pull('words', { recipe: 'onnxruntime', labels: ['embeddings'], checkpoint: '/models/words' });
    await assert.rejects(ai.run({ type: 'embed', model: 'words', input: { audio: wav(1) } }), /reads words/);
  }));

test('words that name no model never go to it', () =>
  withSound({}, async ai => {
    await assert.rejects(ai.embed('hello'), /no embed model yet/);
    await ai.pull('words', { recipe: 'onnxruntime', labels: ['embeddings'], checkpoint: '/models/words' });
    assert.equal((await ai.embed('hello')).vectors.length, 1, 'the model for words answers');
  }));

test('inside an app archive, the model is copied to where the engine can open it', async () => {
  const from = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const inside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-app-')), 'app.asar', 'ogai-e');
  for (const name of ['dist', 'models', 'kev', 'voices', 'package.json', 'packs.json'])
    fs.cpSync(path.join(from, name), path.join(inside, name), { recursive: true });
  fs.symlinkSync(path.join(from, '..', '..', 'node_modules'), path.join(inside, '..', 'node_modules'));
  const packed = await import(path.join(inside, 'dist', 'index.js'));
  await withSound(
    {},
    (ai, checkpoint) => {
      assert.ok(!checkpoint.includes('.asar'), checkpoint);
      for (const file of ['embedding_model.onnx', 'melspectrogram.onnx'])
        assert.deepEqual(
          fs.readFileSync(path.join(path.dirname(checkpoint), file)),
          fs.readFileSync(path.join(inside, 'models', 'openwakeword', file))
        );
    },
    packed.serve
  );
});
