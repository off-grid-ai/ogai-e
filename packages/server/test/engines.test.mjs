import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bundledModels,
  engineBin,
  engineCards,
  engineEnv,
  lemonadeBody,
  lemonadeConfig,
  modelServes,
  plainInput,
  readEngineFolder,
  usableChip
} from '../dist/index.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-home-'));
function folder(backend) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-engine-'));
  fs.writeFileSync(
    path.join(dir, 'engine.json'),
    JSON.stringify({
      backend,
      models: [
        { id: 'Xenova/all-MiniLM-L6-v2', kind: 'embedding', files: ['MiniLM-L6-v2-f32.gguf'] },
        { id: 'Xenova/ms-marco-MiniLM-L-6-v2', kind: 'reranking', files: ['ms-marco-MiniLM-L6-v2-f16.gguf'] },
        { id: 'kokoro-82m', kind: 'voice', files: ['kokoro-82m-f16.gguf', 'mmproj-kokoro-82m-f16.gguf'] }
      ]
    })
  );
  return readEngineFolder(dir);
}

test('the CUDA pack points Lemonade at its -cuda engines, with the -cpu ones as the processor build', () => {
  const f = folder('cuda');
  const config = lemonadeConfig(f, 'cuda', 13620, 2);
  assert.equal(config.llamacpp.backend, 'cuda');
  assert.equal(config.llamacpp.cuda_bin, engineBin(f, 'llama', 'cuda'));
  assert.match(config.sdcpp.cuda_bin, /bin[/\\]sd-cuda[/\\]sd-server/);
  assert.match(config.whispercpp.cuda_bin, /bin[/\\]whisper-cuda[/\\]whisper-server/);
  assert.equal(config.offline, false, 'models are pulled on request');
  assert.equal(config.no_fetch_executables, true, 'programs only ever come from the checked pack');
});

test('an NVIDIA engine kept outside the folder is used there, and the folder’s own stay for the rest', () => {
  const { dir } = folder('vulkan');
  const program = (...at) => {
    fs.mkdirSync(path.join(...at, '..'), { recursive: true });
    fs.writeFileSync(path.join(...at), '');
    return path.join(...at);
  };
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const vulkan = program(dir, 'bin', 'llama', name);
  const speech = program(dir, 'bin', 'whisper', name.replace('llama', 'whisper'));
  const cuda = program(dir, 'nvidia', 'llama-cuda', name);
  const f = readEngineFolder(dir, { llama: { cuda } });
  const config = lemonadeConfig(f, 'cuda', 13620, 2);
  assert.deepEqual([config.llamacpp.backend, config.llamacpp.cuda_bin], ['cuda', cuda]);
  assert.equal(config.llamacpp.vulkan_bin, vulkan);
  assert.deepEqual([config.whispercpp.backend, config.whispercpp.vulkan_bin], ['vulkan', speech]);
});

const linuxOnly = { skip: process.platform !== 'linux' && 'only Linux finds libraries this way' };
test(
  'an NVIDIA engine kept elsewhere is asked for its card with its own libraries, not the pack’s',
  linuxOnly,
  async () => {
    const { dir } = folder('vulkan');
    // A real engine loads the first copy of its chip library on the path, and the wrong chip's lists no device.
    const engine = (at, device) => {
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'libggml.so'), device);
      const script = `#!/bin/sh\nIFS=:; for d in $LD_LIBRARY_PATH; do [ -f "$d/libggml.so" ] && break; done
[ "$(cat "$d/libggml.so")" = ${device} ] && echo "  ${device}0: a card (8192 MiB, 8000 MiB free)"; exit 0\n`;
      fs.writeFileSync(path.join(at, 'llama-server'), script, { mode: 0o755 });
      return path.join(at, 'llama-server');
    };
    engine(path.join(dir, 'bin', 'llama'), 'Vulkan');
    const cuda = engine(path.join(dir, 'nvidia', 'llama-cuda'), 'CUDA');
    assert.equal(await usableChip(readEngineFolder(dir, { llama: { cuda } })), 'cuda');
    assert.equal(await usableChip(readEngineFolder(dir)), 'vulkan');
  }
);

test('the chip is found with whichever engine was built for it, chat or pictures', linuxOnly, async () => {
  const { dir } = folder('vulkan');
  // The chat engine has no NVIDIA build here; the picture engine has.
  const engine = (at, name, device) => {
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, name), `#!/bin/sh\nprintf '${device}0\\ta card\\nCPU\\ta processor\\n'\n`, {
      mode: 0o755
    });
    return path.join(at, name);
  };
  engine(path.join(dir, 'bin', 'llama'), 'llama-server', 'Vulkan');
  const cuda = engine(path.join(dir, 'nvidia', 'sd-cuda'), 'sd-server', 'CUDA');
  assert.equal(await usableChip(readEngineFolder(dir, { sd: { cuda } })), 'cuda');
  // Pictures alone: no chat engine at all.
  fs.rmSync(path.join(dir, 'bin', 'llama'), { recursive: true });
  engine(path.join(dir, 'bin', 'sd'), 'sd-server', 'Vulkan');
  assert.equal(await usableChip(readEngineFolder(dir)), 'vulkan');
});

test('a graphics card drawn by the processor is not a card', linuxOnly, async () => {
  const { dir } = folder('vulkan');
  const at = path.join(dir, 'bin', 'llama');
  fs.mkdirSync(at, { recursive: true });
  const list = 'Available devices:\\n  Vulkan0: llvmpipe (LLVM 19.1.7, 256 bits) (64000 MiB, 64000 MiB free)\\n';
  fs.writeFileSync(path.join(at, 'llama-server'), `#!/bin/sh\nprintf '${list}'\n`, { mode: 0o755 });
  assert.equal(await usableChip(readEngineFolder(dir)), 'cpu');
});

test('one engine program says which cards it finds, and whether to use it for them', linuxOnly, async () => {
  const asked = async (engine, chip, script) => {
    const program = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-cards-')), `${engine}-server`);
    fs.writeFileSync(program, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return engineCards(program, engine, chip);
  };
  const chat = `printf 'Available devices:\\n  Vulkan0: Some Card (Rev 1) (12288 MiB, 11800 MiB free)\\n  Vulkan1: llvmpipe (LLVM 17) (64000 MiB, 64000 MiB free)\\n'`;
  const card = { name: 'Some Card (Rev 1)', memory: { totalMB: 12288, freeMB: 11800 } };
  assert.deepEqual(await asked('llama', 'vulkan', chat), { usable: true, cards: [card] });
  assert.deepEqual(await asked('llama', 'cuda', chat), { usable: false, cards: [] });
  assert.deepEqual(await asked('llama', 'vulkan', 'exit 1'), { usable: false, cards: [] });

  const pictures = devices => `printf '${devices}CPU\\tSome Processor\\n'`;
  const drawn = await asked('sd', 'vulkan', pictures('Vulkan0\\tSome Card\\n'));
  assert.deepEqual(drawn, { usable: true, cards: [{ name: 'Some Card' }] });
  for (const devices of ['', 'Vulkan0\\tllvmpipe (LLVM 20.1)\\n'])
    assert.deepEqual(await asked('sd', 'vulkan', pictures(devices)), { usable: false, cards: [] });
  assert.deepEqual(await asked('sd', 'vulkan', 'exit 1'), { usable: true, cards: [] }, 'an older build cannot list');
});

test('a chip the engines did not find here is never offered to a model', () => {
  const f = folder('cuda');
  const config = lemonadeConfig(f, 'cpu', 13620, 2, ['cuda', 'metal', 'vulkan']);
  assert.equal(config.llamacpp.backend, 'cpu');
  assert.deepEqual([config.llamacpp.cuda_bin, config.llamacpp.vulkan_bin], [undefined, undefined]);
});

test('with no graphics card here, LiteRT is not offered the one Windows makes of software', () => {
  const f = folder('vulkan');
  for (const program of [
    engineBin(f, 'llama', 'vulkan'),
    path.join(f.dir, 'bin', 'litert-server', process.platform === 'win32' ? 'litert-server.exe' : 'litert-server')
  ]) {
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '');
  }
  const chips = absent => Object.keys(lemonadeConfig(f, 'cpu', 13620, 2, absent).litert);
  assert.deepEqual(chips(['cuda', 'metal', 'vulkan']), ['cpu_bin']);
  assert.deepEqual(chips([]), ['gpu_bin', 'cpu_bin']);
});

test('with no graphics card here, search and voices are never sent to one: a failed load empties the memory', () => {
  const chips = (backend, absent) => {
    const f = folder(backend);
    const chat = engineBin(f, 'llama', backend);
    fs.mkdirSync(path.dirname(chat), { recursive: true });
    fs.writeFileSync(chat, '');
    const search = path.join(f.dir, 'bin', 'ort-server');
    fs.mkdirSync(search, { recursive: true });
    fs.writeFileSync(path.join(search, process.platform === 'win32' ? 'ort-server.exe' : 'ort-server'), '');
    fs.writeFileSync(path.join(search, 'chips.json'), JSON.stringify(['dml', 'webgpu', 'cpu']));
    const { onnxruntime } = lemonadeConfig(readEngineFolder(f.dir), 'cpu', 13620, 2, absent);
    return Object.keys(onnxruntime).filter(name => name.endsWith('_bin'));
  };
  const looked = ['cuda', 'metal', 'vulkan'];
  assert.deepEqual(chips('vulkan', looked), ['cpu_bin']);
  assert.deepEqual(chips('vulkan', []), ['directml_bin', 'webgpu_bin', 'cpu_bin'], 'a card, or the person chose');
  assert.deepEqual(chips('cpu', looked), ['directml_bin', 'webgpu_bin', 'cpu_bin'], 'no engine here could look');
});

test('Vulkan and Metal packs name their engines without a suffix', () => {
  assert.match(engineBin(folder('vulkan'), 'llama', 'vulkan'), /bin[/\\]llama[/\\]llama-server/);
  const metal = lemonadeConfig(folder('metal'), 'metal', 13620, 2);
  assert.ok(metal.whispercpp.ane_bin, 'speech on a Mac can use the Neural Engine too');
});

test('the pack’s own models are listed for Lemonade by what they do', () => {
  const models = bundledModels(folder('vulkan'), home);
  assert.deepEqual(models['Xenova/all-MiniLM-L6-v2'].labels, ['custom', 'embeddings']);
  assert.deepEqual(models['Xenova/ms-marco-MiniLM-L-6-v2'].labels, ['custom', 'reranking']);
  assert.deepEqual(models['kokoro-82m'].labels, ['custom', 'tts']);
  assert.match(models['kokoro-82m'].checkpoints.mmproj, /mmproj-kokoro/);
});

test('a CUDA pack that carries Kokoros and the voice as ONNX speaks through it, under the same name', () => {
  const f = folder('cuda');
  const plain = bundledModels(f, home);
  assert.equal(plain['kokoro-82m'].recipe, 'llamacpp', 'without Kokoros the voice stays on llama.cpp');
  fs.mkdirSync(path.join(f.dir, 'bin', 'koko'), { recursive: true });
  fs.writeFileSync(path.join(f.dir, 'bin', 'koko', process.platform === 'win32' ? 'koko.exe' : 'koko'), '');
  assert.equal(bundledModels(f, home)['kokoro-82m'].recipe, 'llamacpp', 'nor without the ONNX voice');
  fs.mkdirSync(path.join(f.dir, 'models', 'kokoro-onnx'), { recursive: true });
  fs.writeFileSync(path.join(f.dir, 'models', 'kokoro-onnx', 'index.json'), '{}');
  const voice = bundledModels(f, home)['kokoro-82m'];
  assert.equal(voice.recipe, 'kokoro');
  assert.deepEqual(voice.labels, ['custom', 'tts']);
  assert.match(voice.checkpoint, /kokoro-onnx[/\\]index\.json$/);
  assert.match(lemonadeConfig(f, 'cuda', 13620, 2).kokoro.cuda_bin, /bin[/\\]koko[/\\]koko/);
});

test('a model serves the types its labels say', () => {
  assert.ok(modelServes({ id: 'LFM3-1.7B-GGUF', recipe: 'llamacpp', labels: ['chat', 'reasoning'] }, 'chat'));
  assert.ok(!modelServes({ id: 'MiniLM', recipe: 'llamacpp', labels: ['embeddings'] }, 'chat'));
  assert.ok(modelServes({ id: 'Whisper-Base', recipe: 'whispercpp', labels: ['transcription'] }, 'stt'));
  assert.ok(modelServes({ id: 'Wan', recipe: 'sd-cpp', labels: ['video'] }, 'video'));
  assert.ok(!modelServes({ id: 'Wan', recipe: 'sd-cpp', labels: ['video'] }, 'image'));
});

test('chat keeps stream and the model it was resolved to', async () => {
  const body = await lemonadeBody('chat', 'LFM3-1.7B-GGUF', {
    type: 'chat',
    model: 'lfm3',
    input: { messages: [] },
    stream: true
  });
  assert.deepEqual(JSON.parse(body.body), { messages: [], model: 'LFM3-1.7B-GGUF', stream: true });
});

test('a plain-string input lands where each type looks for it', () => {
  const run = body => JSON.parse(plainInput(JSON.stringify(body))).input;
  assert.deepEqual(run({ type: 'embed', input: 'hi' }), { input: 'hi' });
  assert.deepEqual(run({ type: 'tts', input: 'hi' }), { text: 'hi' });
  assert.deepEqual(run({ type: 'image', input: 'a cat' }), { prompt: 'a cat' });
  assert.deepEqual(run({ type: 'chat', input: 'hi' }), { messages: [{ role: 'user', content: 'hi' }] });
  assert.deepEqual(run({ type: 'stt', input: 'abc' }), 'abc');
  assert.deepEqual(run({ type: 'embed', input: { input: 'x' } }), { input: 'x' });
});

test('no engine sends usage data, on any system, whatever the environment says', t => {
  const here = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', here));
  for (const platform of ['linux', 'win32', 'darwin']) {
    Object.defineProperty(process, 'platform', { ...here, value: platform });
    const env = engineEnv(folder('cpu'), { ORT_DISABLE_TELEMETRY: '0', KEPT: 'yes' });
    for (const name of ['ORT_DISABLE_TELEMETRY', 'ORT_RUNNING_UNIT_TESTS', 'DO_NOT_TRACK'])
      assert.equal(env[name], '1', `${name} on ${platform}`);
    assert.equal(env.KEPT, 'yes', platform);
  }
});
