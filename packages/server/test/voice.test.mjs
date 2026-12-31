// Text read aloud, through the real SDK and the real server; only the engine program and eSpeak are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const SPEECH = '/api/v1/audio/speech';
const samples = wav => (wav.length - 44) / 2;

async function withVoice(
  { speaks = { vulkan: 'voice', cpu: 'voice' }, espeak, recipe = 'kokoro', source, chips },
  use
) {
  const engines = fakeEngines({ speaks });
  if (chips) {
    const folder = path.join(engines.dir, 'bin', 'ort-server');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'ort-server'), '');
    fs.writeFileSync(path.join(folder, 'chips.json'), JSON.stringify(chips));
  } else if (recipe !== 'kokoro') engines.install(recipe, 'cpu');
  if (espeak) {
    // Says each word back in capitals, a `_` between letters, after the voice it was asked for.
    const folder = path.join(engines.dir, 'bin', 'espeak-ng');
    fs.mkdirSync(folder, { recursive: true });
    const says = `
/** As eSpeak does: the last letter is lost unless the line ends. */
function say(args, text) {
  const voice = args[args.indexOf('-v') + 1];
  const words = text.slice(0, -1);
  if (words === 'broken') return { status: 1, said: '', complained: 'no such voice' };
  return { status: 0, said: [...voice + ' ' + words].join('_').toUpperCase() + '\\n', complained: '' };
}`;
    // The native program runs once for each phrase; the script stays open and answers them all.
    const native = `#!${process.execPath}
${says}
const { status, said, complained } = say(process.argv, require('node:fs').readFileSync(0, 'utf8'));
process.stdout.write(said);
process.stderr.write(complained);
process.exitCode = status;
`;
    const script = `${says}
require('node:fs').appendFileSync(__dirname + '/started.txt', process.pid + ' ');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, args, words } = JSON.parse(line);
  if (words.startsWith('crash')) process.exit(3);
  console.log(JSON.stringify({ id, ...say(args, words) }));
});
`;
    if (espeak === 'script') fs.writeFileSync(path.join(folder, 'espeak-ng.cjs'), script);
    else fs.writeFileSync(path.join(folder, 'espeak-ng'), native, { mode: 0o755 });
  }
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('kokoro', { recipe, labels: ['tts'], checkpoint: '/models/kokoro.gguf', ...source });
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

test('a word longer than a voice can read at once is read to its end', () =>
  withVoice({}, async (ai, engines) => {
    const word = 'x'.repeat(700);
    await ai.speak(word, { model: 'kokoro', voice: 'af_heart' });
    const read = engines.calls(SPEECH).map(({ input }) => input);
    assert.equal(read.join(''), word);
    assert.ok(read.every(part => part.length <= 300));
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

test('on Windows eSpeak is a script: one process reads every phrase, and a new one starts if it dies', () =>
  withVoice({ espeak: 'script' }, async (ai, engines) => {
    const say = words => ai.speak(words, { model: 'kokoro', voice: 'ff_siwis' });
    const started = () =>
      fs
        .readFileSync(path.join(engines.dir, 'bin', 'espeak-ng', 'started.txt'), 'utf8')
        .trim()
        .split(' ').length;
    await say('Bonjour, ami.');
    await say('Merci.');
    assert.deepEqual(
      engines.calls(SPEECH).map(({ input }) => input),
      ['FR BONJOUR, FR AMI.', 'FR MERCI.']
    );
    await assert.rejects(say('broken'), /no such voice/);
    assert.equal(started(), 1);
    await assert.rejects(say('crash'), /eSpeak stopped/);
    await say('Merci.');
    assert.equal(engines.calls(SPEECH).at(-1).input, 'FR MERCI.');
    assert.ok(started() > 1);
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

/** A Piper voice on the disk: `^`, `$` and `_` as Piper has them, then a number for each letter eSpeak says. */
function piperVoice(folder, more = {}) {
  const file = path.join(folder, 'de_DE-anna-medium.onnx');
  const letters = Object.fromEntries([...'DE HALO!'].map((letter, i) => [letter, [10 + i]]));
  const settings = {
    audio: { sample_rate: 22_050 },
    espeak: { voice: 'de' },
    inference: { noise_scale: 0.5, length_scale: 2, noise_w: 0.25 },
    phoneme_id_map: { _: [0], '^': [1], $: [2], ...letters },
    ...more
  };
  fs.writeFileSync(file, 'an ONNX file');
  fs.writeFileSync(`${file}.json`, JSON.stringify(settings));
  return { recipe: 'onnxruntime', labels: ['tts'], checkpoint: file };
}
const withPiper = (more, use) =>
  withVoice({ espeak: more.espeak ?? true, recipe: 'onnxruntime' }, async (ai, engines) => {
    await ai.pull('anna', piperVoice(engines.dir, more.settings));
    await use(ai, engines);
  });

test('a Piper voice reads its own phonemes, at its own rate and at the speed asked for', () =>
  withPiper({}, async (ai, engines) => {
    const { audio, contentType, ran_on } = await ai.speak('Halo!', { model: 'anna', speed: 2 });
    const [asked, ...rest] = engines.calls('/run');
    // "DE HALO!", each letter with the pad after it, between the start and the end.
    const ids = [1, 0, 10, 0, 11, 0, 12, 0, 13, 0, 14, 0, 15, 0, 16, 0, 17, 0, 2];
    assert.deepEqual(asked, {
      input: { type: 'int64', dims: [1, ids.length], values: ids },
      input_lengths: { type: 'int64', dims: [1], values: [ids.length] },
      scales: { type: 'float32', dims: [3], values: [0.5, 1, 0.25] }
    });
    assert.equal(rest.length, 0);
    const wav = Buffer.from(audio);
    assert.deepEqual([wav.readUInt32LE(24), samples(wav)], [22_050, ids.length]);
    // Louder than a sample can be is as loud as it can be.
    assert.deepEqual([wav.readInt16LE(44), wav.readInt16LE(46)], [16_384, -32_767]);
    assert.deepEqual([contentType, ran_on.runtime, ran_on.device], ['audio/wav', 'onnxruntime', 'cpu']);
    assert.deepEqual(
      (await ai.loaded()).map(({ model }) => model),
      ['anna']
    );
    await ai.speak('Halo!', { model: 'anna' });
    assert.equal(engines.calls('/api/v1/load').length, 1);
  }));

const withPiperOnMac = use =>
  withVoice({ espeak: true, recipe: 'onnxruntime', chips: ['coreml', 'webgpu', 'cpu'] }, async (ai, engines) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    try {
      await ai.pull('anna', piperVoice(engines.dir));
      await use(ai);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

test(
  'on a Mac a voice goes to Core ML, and a search model to the processor',
  { skip: process.platform === 'win32' },
  () =>
    withPiperOnMac(async ai => {
      await ai.pull('finder', { recipe: 'onnxruntime', labels: ['embeddings'], checkpoint: '/models/finder.onnx' });
      assert.equal((await ai.speak('Halo!', { model: 'anna' })).ran_on.device, 'ane');
      await ai.unload('anna');
      assert.equal((await ai.load('anna')).device, 'ane');
      assert.equal((await ai.load('finder')).device, 'cpu');
    })
);

test(
  'the reply names the chip the voice is on, and a request that insists on another chip gets that one',
  { skip: process.platform === 'win32' },
  () =>
    withPiperOnMac(async ai => {
      const spokenOn = async more => (await ai.speak('Halo!', { model: 'anna', ...more })).ran_on.device;
      const isOn = async () => (await ai.loaded()).map(({ device }) => device);
      assert.equal(await spokenOn({ device: 'cpu' }), 'cpu');
      assert.equal(await spokenOn(), 'cpu');
      assert.deepEqual(await isOn(), ['cpu']);
      assert.equal(await spokenOn({ device: 'ane' }), 'ane');
      assert.deepEqual(await isOn(), ['ane']);
    })
);

test('a Piper voice with many speakers uses its first, and starts with the first sentence', () =>
  withPiper({ settings: { num_speakers: 4 } }, async (ai, engines) => {
    const parts = [];
    await ai.speak(`${FIRST} ${REST}`, { model: 'anna', onPart: (_, { index, count }) => parts.push([index, count]) });
    assert.deepEqual(parts, [
      [0, 2],
      [1, 2]
    ]);
    assert.deepEqual(engines.calls('/run')[0].sid, { type: 'int64', dims: [1], values: [0] });
  }));

test('a Piper voice that can not speak says why', async () => {
  await withPiper({ espeak: false }, ai => assert.rejects(ai.speak('Halo!', { model: 'anna' }), /no eSpeak NG/));
  await withPiper({}, async (ai, engines) => {
    fs.rmSync(path.join(engines.dir, 'de_DE-anna-medium.onnx.json'));
    await assert.rejects(ai.speak('Halo!', { model: 'anna' }), /no settings file/);
  });
});

test('what the ONNX engine says went wrong reaches the caller', () =>
  withPiper({ settings: { phoneme_id_map: { H: [99] } } }, ai =>
    assert.rejects(ai.speak('Halo!', { model: 'anna' }), /did not run/)
  ));

/** Kokoro's package as Hugging Face has it. Each capital letter eSpeak says is a symbol; `(` is none of them. */
function kokoroPackage() {
  const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-kokoro-')), 'Kokoro-82M-v1.0-ONNX');
  fs.mkdirSync(path.join(home, 'onnx'), { recursive: true });
  const symbols = ['$', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ' ', ',', '.', '!'];
  const vocab = Object.fromEntries(symbols.map((symbol, i) => [symbol, i]));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ model_type: 'style_text_to_speech_2' }));
  fs.writeFileSync(path.join(home, 'tokenizer.json'), JSON.stringify({ model: { vocab } }));
  const checkpoint = path.join(home, 'onnx', 'model.onnx');
  fs.writeFileSync(checkpoint, 'an ONNX file');
  const read = ids => ids.map(id => symbols[id]).join('');
  return { source: { checkpoint }, read };
}
const withKokoroPackage = use => {
  const { source, read } = kokoroPackage();
  return withVoice({ espeak: true, recipe: 'onnxruntime', source }, (ai, engines) =>
    use(ai, engines, () => engines.calls('/run').map(({ input_ids }) => read(input_ids.values)))
  );
};

test("Kokoro's ONNX package speaks from its own files, in each voice's own style", () =>
  withKokoroPackage(async (ai, engines, heard) => {
    const { audio, ran_on } = await ai.speak('Hi!', { model: 'kokoro', voice: 'af_heart', speed: 1.5 });
    const [{ input_ids, style, speed }] = engines.calls('/run');
    assert.deepEqual(input_ids.dims, [1, input_ids.values.length]);
    assert.deepEqual([style.dims, speed.values], [[1, 256], [1.5]]);
    assert.equal(Buffer.from(audio).readUInt32LE(24), 24_000);
    assert.equal(ran_on.runtime, 'onnxruntime');
    assert.match(heard()[0], /^\$.*HI!\$$/);
    await ai.speak('Hi!', { model: 'kokoro', voice: 'bf_emma' });
    await ai.speak('Hi!', { model: 'kokoro', voice: 'ff_siwis' });
    const styles = engines.calls('/run').map(call => call.style.values.join());
    assert.equal(new Set(styles).size, 3);
    // American, British, French.
    assert.deepEqual(
      heard().map(said => /[A-Z-]+/.exec(said)[0]),
      ['ENUS', 'EN', 'FR']
    );
  }));

test('English is read the way people say it: times, years, money and titles', () =>
  withKokoroPackage(async (ai, _, heard) => {
    const say = async words => {
      await ai.speak(words, { model: 'kokoro', voice: 'bf_emma' });
      return heard()
        .at(-1)
        .replace(/EN |\$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    };
    assert.equal(await say('Dr. Smith etc'), 'DOCTOR SMITH ETC');
    const numbers = await say('At 3:05 in 1905 it cost $4.50 or £1');
    for (const said of ['OH', 'DOLLARS AND', 'CENTS', 'POUND']) assert.ok(numbers.includes(said), numbers);
  }));

test('a voice Kokoro does not have is refused, and names no file', () =>
  withKokoroPackage(async ai => {
    await assert.rejects(ai.speak('Hi!', { model: 'kokoro', voice: 'af_nobody' }), /no voice called af_nobody/);
    await assert.rejects(ai.speak('Hi!', { model: 'kokoro', voice: '../../secret' }), /no voice called/);
  }));
