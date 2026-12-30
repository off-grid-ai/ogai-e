// Text read aloud, through the real SDK and the real server; only the engine program and eSpeak are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const SPEECH = '/api/v1/audio/speech';
const samples = wav => (wav.length - 44) / 2;

async function withVoice({ speaks = { vulkan: 'voice', cpu: 'voice' }, espeak, recipe = 'kokoro' }, use) {
  const engines = fakeEngines({ speaks });
  if (recipe !== 'kokoro') engines.install(recipe, 'cpu');
  if (espeak) {
    // Says each word back in capitals, a `_` between letters, after the voice it was asked for.
    const folder = path.join(engines.dir, 'bin', 'espeak-ng');
    fs.mkdirSync(folder, { recursive: true });
    const script = `#!${process.execPath}
const fs = require('node:fs');
const voice = process.argv[process.argv.indexOf('-v') + 1];
const words = fs.readFileSync(0, 'utf8').trim();
if (words === 'broken') { console.error('no such voice'); process.exit(1); }
console.log([...voice + ' ' + words].join('_').toUpperCase());
`;
    fs.writeFileSync(path.join(folder, 'espeak-ng'), script, { mode: 0o755 });
  }
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('kokoro', { recipe, labels: ['tts'], checkpoint: '/models/kokoro.gguf' });
    await use(ai, engines);
  } finally {
    await server.stop();
  }
}

const FIRST = 'Your order is on its way.';
const REST = 'It left the warehouse this morning and should reach you before six in the evening.';

test('a voice starts with the first sentence, and the whole is every part joined', () =>
  withVoice({}, async (ai, engines) => {
    const parts = [];
    const reply = await ai.speak(`${FIRST} ${REST}`, {
      model: 'kokoro',
      voice: 'af_heart',
      onPart: (audio, part) => parts.push({ samples: samples(audio), ...part })
    });
    assert.deepEqual(parts, [
      { samples: FIRST.length, index: 0, count: 2 },
      { samples: REST.length, index: 1, count: 2 }
    ]);
    assert.equal(samples(reply.audio), FIRST.length + REST.length);
    assert.equal(Buffer.from(reply.audio).readUInt32LE(40), 2 * (FIRST.length + REST.length));
    assert.deepEqual([reply.contentType, reply.ran_on.runtime, reply.ran_on.device], ['audio/wav', 'kokoro', 'vulkan']);
    assert.deepEqual(
      engines.calls(SPEECH).map(({ input, voice }) => [input, voice]),
      [
        [FIRST, 'af_heart'],
        [REST, 'af_heart']
      ]
    );
  }));

test('a long text loses no word, and no part is longer than a voice can read', () =>
  withVoice({}, async (ai, engines) => {
    const text = Array.from({ length: 120 }, (_, i) => `Line ${i} has a few words, and then some more.`).join(' ');
    const reply = await ai.speak(text, { model: 'kokoro', voice: 'af_heart' });
    const read = engines.calls(SPEECH).map(({ input }) => input);
    assert.equal(read.join(' '), text);
    assert.ok(read.every(part => part.length <= 300));
    assert.equal(samples(reply.audio), read.join('').length);
    assert.equal(reply.ran_on.device, 'vulkan');
  }));

test('emoji are not read out', () =>
  withVoice({}, async (ai, engines) => {
    await ai.speak('Well done 🎉 👩‍💻!', { model: 'kokoro', voice: 'af_heart' });
    assert.deepEqual(
      engines.calls(SPEECH).map(({ input }) => input),
      ['Well done!']
    );
    await assert.rejects(ai.speak('🎉', { model: 'kokoro', voice: 'af_heart' }), /nothing to speak/);
  }));

test('a French voice reads phonemes, with the punctuation kept', () =>
  withVoice({ espeak: true }, async (ai, engines) => {
    await ai.speak('Bonjour, ami.', { model: 'kokoro', voice: 'ff_siwis' });
    const [asked] = engines.calls(SPEECH);
    assert.deepEqual([asked.input, asked.raw_prompt], ['FR BONJOUR, FR AMI.', true]);
    await assert.rejects(ai.speak('broken', { model: 'kokoro', voice: 'ff_siwis' }), /no such voice/);
  }));

test('without eSpeak a French voice says so, and an English one still speaks', () =>
  withVoice({}, async ai => {
    await assert.rejects(ai.speak('Bonjour.', { model: 'kokoro', voice: 'ff_siwis' }), /language of ff_siwis/);
    assert.ok((await ai.speak('Hello.', { model: 'kokoro', voice: 'af_heart' })).audio.length > 44);
  }));

test('a chip that gives back silence hands the words to the next one, and the reply says so', () =>
  withVoice({ speaks: { vulkan: 'silence', cpu: 'voice' } }, async ai => {
    const { ran_on } = await ai.speak('Hello there.', { model: 'kokoro', voice: 'af_heart' });
    assert.equal(ran_on.device, 'cpu');
    assert.deepEqual(
      ran_on.fallback_from.map(({ device, reason }) => [device, reason]),
      [['vulkan', 'The voice came back silent.']]
    );
  }));

test('a voice that no chip can speak says why', () =>
  withVoice({ speaks: { cpu: 'out of memory' } }, async ai => {
    await assert.rejects(ai.speak('Hello.', { model: 'kokoro', voice: 'af_heart' }), /out of memory/);
    await assert.rejects(ai.speak('Hello.', { model: 'kokoro', voice: 'af_heart', onPart: () => {} }), /out of memory/);
  }));
