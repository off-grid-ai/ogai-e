// Speech models that are not Whisper, through the real SDK and the real server; only the engine programs are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';
import { CHECK_REPORTS } from './reports-off.mjs';

process.env.TMPDIR = fs.mkdtempSync(`${os.tmpdir()}/ogai-e-listeners-test-`);

const CHAT = '/api/v1/chat/completions';

/** Seconds of quiet and of voice, as `[seconds, loudness]`, in a 16 kHz mono WAV. */
function recording(...parts) {
  const bytes = parts.reduce((sum, [seconds]) => sum + seconds * 32_000, 0);
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  [16, 0x10001, 16_000, 32_000, 0x100002].forEach((value, i) => wav.writeUInt32LE(value, 16 + 4 * i));
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  let at = 44;
  for (const [seconds, loudness] of parts)
    for (let i = 0; i < seconds * 16_000; i++, at += 2)
      wav.writeInt16LE(Math.round(Math.sin(i / 8) * loudness * 32767), at);
  return wav;
}
const SPOKEN = recording([1, 0.2]);
/** 70 seconds with a pause at 25 and at 50, so it is heard in three parts. */
const LONG = recording([25, 0.2], [0.5, 0], [24.5, 0.2], [0.5, 0], [19.5, 0.2]);

async function withServer(options, use) {
  const engines = fakeEngines({ hears: options.hears ?? {}, chips: ['vulkan', 'cpu'] });
  const server = await serve({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    log: () => {},
    ...(options.parakeet ? { parakeet: options.parakeet(engines.dir) } : {})
  });
  try {
    await use(new Ogai({ baseURL: server.url }), engines);
  } finally {
    await server.stop();
  }
}

const withQwen = (writes, use) =>
  withServer({ hears: { 'qwen-asr.gguf': { writes } } }, async (ai, engines) => {
    await ai.pull('qwen-asr', {
      recipe: 'llamacpp',
      labels: ['transcription'],
      checkpoints: { main: '/models/qwen-asr.gguf', mmproj: '/models/qwen-asr.mmproj.gguf' }
    });
    await use(ai, engines);
  });

test('Qwen3-ASR gives the words, and the language it heard', () =>
  withQwen(['language German<asr_text>Guten Tag.'], async (ai, engines) => {
    const reply = await ai.transcribe(SPOKEN, { model: 'qwen-asr' });
    assert.equal(reply.text, 'Guten Tag.');
    assert.equal(reply.language, 'de');
    assert.equal(reply.ran_on.runtime, 'llama.cpp');
    const [asked] = engines.calls(CHAT);
    assert.equal(asked.messages.length, 1);
    assert.equal(asked.messages[0].content[0].type, 'input_audio');
    assert.equal(asked.temperature, 0);
  }));

test('Qwen3-ASR is told a language the caller knows, by the name it uses', () =>
  withQwen(['Bonjour.'], async (ai, engines) => {
    const reply = await ai.transcribe(SPOKEN, { model: 'qwen-asr', language: 'fr' });
    assert.deepEqual([reply.text, reply.language], ['Bonjour.', 'fr']);
    assert.deepEqual(engines.calls(CHAT)[0].messages[1], {
      role: 'assistant',
      content: 'language French<asr_text>'
    });
  }));

test('Qwen3-ASR hears a long recording in parts of 30 seconds at most, and each has its time', () =>
  withQwen(['language English<asr_text>One.', 'Two.', 'Three.'], async (ai, engines) => {
    const reply = await ai.transcribe(LONG, { model: 'qwen-asr', timestamps: true });
    assert.equal(reply.text, 'One. Two. Three.');
    assert.deepEqual(
      reply.segments.map(({ start, end, text }) => [Math.round(start), Math.round(end), text]),
      [
        [0, 25, 'One.'],
        [25, 50, 'Two.'],
        [50, 70, 'Three.']
      ]
    );
    // Loaded once, small, and without a memory of recordings it will never hear again.
    const loads = engines.calls('/api/v1/load');
    assert.equal(loads.length, 1);
    assert.equal(loads[0].ctx_size, 4096);
    assert.match(loads[0].llamacpp_args, /--cache-ram 0/);
  }));

/** A stand-in for sherpa-onnx's program: it says which file it heard, and keeps what it was asked. */
function fakeParakeet(dir, script = '') {
  const program = path.join(dir, 'sherpa-onnx-offline');
  fs.writeFileSync(
    program,
    `#!${process.execPath}
${CHECK_REPORTS}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(dir, 'asked.jsonl'))}, JSON.stringify(args) + '\\n');
${script}
console.error('num threads: 4');
for (const file of args.filter(arg => arg.endsWith('.wav'))) {
  const seconds = (fs.statSync(file).size - 44) / 32000;
  console.log(JSON.stringify({ text: ' heard "' + Math.round(seconds) + '" s', tokens: [] }));
}
`,
    { mode: 0o755 }
  );
  return program;
}
const askedIn = dir =>
  fs
    .readFileSync(path.join(dir, 'asked.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));

const FILES = {
  main: '/models/v3.encoder.int8.onnx',
  decoder: '/models/v3.decoder.int8.onnx',
  joiner: '/models/v3.joiner.int8.onnx',
  tokens: '/models/v3.tokens.txt'
};
const withParakeet = (use, { script, checkpoints = FILES } = {}) =>
  withServer({ parakeet: dir => fakeParakeet(dir, script) }, async (ai, engines) => {
    await ai.pull('parakeet-v3', { recipe: 'onnxruntime', labels: ['transcription'], checkpoints });
    await use(ai, engines);
  });

test('Parakeet hears a recording with the files people already have', () =>
  withParakeet(async (ai, engines) => {
    const reply = await ai.transcribe(SPOKEN, { model: 'parakeet-v3' });
    assert.equal(reply.text, 'heard "1" s');
    assert.deepEqual([reply.ran_on.runtime, reply.ran_on.device], ['sherpa-onnx', 'cpu']);
    const [args] = askedIn(engines.dir);
    for (const flag of [
      '--encoder=/models/v3.encoder.int8.onnx',
      '--decoder=/models/v3.decoder.int8.onnx',
      '--joiner=/models/v3.joiner.int8.onnx',
      '--tokens=/models/v3.tokens.txt',
      '--model-type=nemo_transducer'
    ])
      assert.ok(args.includes(flag), flag);
  }));

test('Parakeet hears an hour a few minutes at a time, and every part has its time', () =>
  withParakeet(async (ai, engines) => {
    const minutes = recording(
      ...Array.from({ length: 12 }, () => [
        [24.5, 0.2],
        [0.5, 0]
      ]).flat()
    );
    const reply = await ai.transcribe(minutes, { model: 'parakeet-v3', timestamps: true });
    assert.equal(reply.segments.length, 12);
    assert.equal(Math.round(reply.segments.at(-1).end), 300);
    const wavs = askedIn(engines.dir).map(args => args.filter(arg => arg.endsWith('.wav')).length);
    assert.deepEqual(wavs, [8, 4]);
  }));

test('silence never reaches Parakeet', () =>
  withParakeet(async (ai, engines) => {
    const reply = await ai.transcribe(recording([2, 0.001]), { model: 'parakeet-v3' });
    assert.deepEqual([reply.text, reply.silent], ['', true]);
    assert.ok(!fs.existsSync(path.join(engines.dir, 'asked.jsonl')));
  }));

test('a Parakeet that fails, or that misses a file, says so', async () => {
  await withParakeet(ai => assert.rejects(ai.transcribe(SPOKEN, { model: 'parakeet-v3' }), /bad joiner/), {
    script: "console.error('bad joiner'); process.exit(1);"
  });
  const three = { main: FILES.main, decoder: FILES.decoder, joiner: FILES.joiner };
  await withParakeet(ai => assert.rejects(ai.transcribe(SPOKEN, { model: 'parakeet-v3' }), /"tokens"/), {
    checkpoints: three
  });
});

test('a caller that leaves stops Parakeet, and nothing is left on the disk', () =>
  withParakeet(
    async (ai, engines) => {
      const leaving = new AbortController();
      const asked = path.join(engines.dir, 'asked.jsonl');
      const reply = ai.transcribe(SPOKEN, { model: 'parakeet-v3', signal: leaving.signal });
      const watch = setInterval(() => fs.existsSync(asked) && leaving.abort(), 20);
      await assert.rejects(reply);
      clearInterval(watch);
      const gone = path.join(engines.dir, 'stopped');
      for (let i = 0; i < 100 && !fs.existsSync(gone); i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(fs.existsSync(gone), 'the program was stopped');
      for (let i = 0; i < 50 && fs.readdirSync(os.tmpdir()).some(name => name.startsWith('ogai-e-speech-')); i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(
        fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('ogai-e-speech-')),
        []
      );
    },
    {
      script: `process.on('SIGTERM', () => { fs.writeFileSync(require('node:path').join(__dirname, 'stopped'), ''); process.exit(1); });
return void setInterval(() => {}, 1000);`
    }
  ));
