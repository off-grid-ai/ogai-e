// Speech to text through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

// Its own folder for temporary files, so what a test leaves behind is not mixed up with another program's.
process.env.TMPDIR = fs.mkdtempSync(`${os.tmpdir()}/ogai-e-stt-test-`);

const ROUTE = '/api/v1/audio/transcriptions';
const says = (...parts) => ({ segments: parts.map((text, i) => ({ id: i, start: i * 2, end: i * 2 + 2, text })) });
const HELLO = says(' Hello there.', ' How are you?');

/** A 16 kHz mono recording: seconds of quiet and of voice, as `[seconds, loudness]`. */
function recording(...parts) {
  const bytes = parts.reduce((sum, [seconds]) => sum + seconds * 32_000, 0);
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  let at = 44;
  for (const [seconds, loudness] of parts)
    for (let i = 0; i < seconds * 16_000; i++, at += 2)
      wav.writeInt16LE(Math.round(Math.sin(i / 8) * loudness * 32767), at);
  return wav;
}
const SPOKEN = recording([1, 0.2]);

// With 16 GB of memory two recordings run at once, and with less only one: these tests run as a computer with 16 GB.
os.totalmem = () => 16 * 2 ** 30;

async function withWhisper(hears, use, options = {}, refuse = {}, { chips, models = '/models' } = {}) {
  const engines = fakeEngines({ hears, refuse, chips });
  const server = await serve({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    chip: chips?.[0] ?? 'vulkan',
    log: () => {},
    ...options
  });
  try {
    const ai = new Ogai({ baseURL: server.url });
    for (const file of Object.keys(hears))
      await ai.pull(file, { recipe: 'whispercpp', labels: ['transcription'], checkpoint: `${models}/${file}` });
    await use(ai, engines, server);
  } finally {
    await server.stop();
  }
}

test('a recording becomes text, and says where it ran', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    const reply = await ai.transcribe(SPOKEN, { model: 'ggml-base.bin' });
    assert.equal(reply.text, 'Hello there. How are you?');
    assert.equal(reply.segments, undefined);
    assert.deepEqual([reply.ran_on.runtime, reply.ran_on.device], ['whisper.cpp', 'vulkan']);
    // Plain text makes Whisper drop the words that cross each 30 s window.
    assert.equal(engines.calls(ROUTE)[0].response_format, 'verbose_json');
  }));

test('each part comes with its time when asked', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async ai => {
    const { segments } = await ai.transcribe(SPOKEN, { model: 'ggml-base.bin', timestamps: true });
    assert.deepEqual(segments, [
      { start: 0, end: 2, text: 'Hello there.' },
      { start: 2, end: 4, text: 'How are you?' }
    ]);
  }));

test('the language and the names to expect reach the model', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    await ai.transcribe(SPOKEN, { model: 'ggml-base.bin', language: 'de', prompt: 'Wednesday, Mentora' });
    const [asked] = engines.calls(ROUTE);
    assert.equal(asked.language, 'de');
    assert.equal(asked.prompt, 'Wednesday, Mentora');
  }));

test('a silent recording comes back empty and no model is run', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    const quiet = recording([2, 0.001]);
    const reply = await ai.transcribe(quiet, { model: 'ggml-base.bin', timestamps: true });
    assert.equal(reply.text, '');
    assert.equal(reply.silent, true);
    assert.deepEqual(reply.segments, []);
    assert.deepEqual(engines.calls(ROUTE), []);
    const heard = await ai.transcribe(quiet, { model: 'ggml-base.bin', skip_silence: false });
    assert.equal(heard.text, 'Hello there. How are you?', 'unless the caller wants it run all the same');
  }));

test('one short word after a long quiet is still heard', () =>
  withWhisper({ 'ggml-base.bin': says(' Yes.') }, async ai => {
    const reply = await ai.transcribe(recording([20, 0], [0.4, 0.02], [5, 0]), { model: 'ggml-base.bin' });
    assert.equal(reply.text, 'Yes.');
  }));

test('a click and the hum of a room are not speech', () =>
  withWhisper({ 'ggml-base.bin': says(' Thanks for watching.') }, async ai => {
    for (const quiet of [recording([10, 0], [0.05, 0.5], [5, 0]), recording([10, 0.001])])
      assert.equal((await ai.transcribe(quiet, { model: 'ggml-base.bin' })).text, '');
  }));

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('any other sound file is read too', { skip: !hasFfmpeg && 'no ffmpeg here' }, () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    const file = `${engines.dir}/memo`;
    fs.writeFileSync(`${file}.wav`, SPOKEN);
    execFileSync('ffmpeg', ['-v', 'error', '-i', `${file}.wav`, '-ar', '44100', '-ac', '2', `${file}.flac`]);
    const reply = await ai.transcribe(fs.readFileSync(`${file}.flac`), {
      model: 'ggml-base.bin',
      filename: 'memo.flac'
    });
    assert.equal(reply.text, 'Hello there. How are you?');
    assert.equal(engines.calls(ROUTE)[0].file.format, 'RIFF');
  })
);

test(
  'a file that is not sound is refused with the reason, and no model is run',
  { skip: !hasFfmpeg && 'no ffmpeg here' },
  () =>
    withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
      const notes = Buffer.from('just some words');
      await assert.rejects(ai.transcribe(notes, { model: 'ggml-base.bin', filename: 'notes.mp3' }), { status: 400 });
      assert.deepEqual(engines.calls(ROUTE), []);
    })
);

test('without ffmpeg the caller learns what is missing', () =>
  withWhisper(
    { 'ggml-base.bin': HELLO },
    ai =>
      assert.rejects(ai.transcribe(Buffer.from('ID3'), { model: 'ggml-base.bin', filename: 'a.mp3' }), /needs ffmpeg/),
    { ffmpeg: '/nowhere/ffmpeg' }
  ));

test('Hindi written in another script is done again by a bigger model that is here', () =>
  withWhisper(
    { 'ggml-tiny.bin': says(' namaste'), 'ggml-medium.en.bin': says(' hello'), 'ggml-small.bin': says(' नमस्ते') },
    async (ai, engines) => {
      const reply = await ai.transcribe(SPOKEN, { model: 'ggml-tiny.bin', language: 'hi' });
      assert.equal(reply.text, 'नमस्ते');
      assert.deepEqual(
        engines.calls(ROUTE).map(call => call.model),
        ['ggml-tiny.bin', 'ggml-small.bin']
      );
      assert.match(engines.calls(ROUTE)[0].prompt, /देवनागरी/);
    }
  ));

test('Hindi in another script with no bigger model here is an error the app can explain', () =>
  withWhisper({ 'ggml-small.bin': says(' namaste') }, ai =>
    assert.rejects(ai.transcribe(SPOKEN, { model: 'ggml-small.bin', language: 'hi' }), error => {
      assert.equal(error.status, 422);
      assert.equal(error.body.error.type, 'wrong_script');
      return true;
    })
  ));

test('OpenAI’s own route gives the same words', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (_ai, _engines, server) => {
    const form = new FormData();
    form.append('file', new Blob([SPOKEN]), 'memo.wav');
    form.append('model', 'ggml-base.bin');
    const reply = await fetch(`${server.url}/v1/audio/transcriptions`, { method: 'POST', body: form });
    assert.equal((await reply.json()).text, 'Hello there. How are you?');
  }));

test('a long recording is heard in parts cut at a pause, and reads as one', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    // Voice with a pause at 9:55, then 10 silent minutes, then voice again: 21 minutes.
    const long = recording([595, 0.2], [1, 0], [4, 0.2], [600, 0], [60, 0.2]);
    const reply = await ai.transcribe(long, { model: 'ggml-base.bin', timestamps: true });
    const sent = engines.calls(ROUTE).map(call => (call.file.bytes - 44) / 32_000);
    assert.ok(sent[0] > 595 && sent[0] < 596, `the first part ends in the pause, at ${sent[0]} s`);
    assert.ok(sent.every(seconds => seconds <= 600));
    assert.equal(reply.text, sent.map(() => 'Hello there. How are you?').join(' '));
    assert.equal(reply.segments[0].start, 0);
    assert.ok(Math.abs(reply.segments[2].start - sent[0]) < 0.01, 'times run on from the start of the recording');
  }));

test('subtitles come with their times', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async ai => {
    const input = { audio: SPOKEN.toString('base64'), filename: 'a.wav', response_format: 'srt' };
    const { raw } = await ai.run({ type: 'stt', model: 'ggml-base.bin', input });
    assert.equal(
      raw,
      '1\n00:00:00,000 --> 00:00:02,000\nHello there.\n\n2\n00:00:02,000 --> 00:00:04,000\nHow are you?\n'
    );
  }));

const leftovers = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('ogai-e-speech-'));

test('a file goes off the disk as it is, and nothing of it is left behind', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (ai, engines) => {
    const before = new Set(leftovers());
    const file = `${engines.dir}/meeting.wav`;
    fs.writeFileSync(file, recording([595, 0.2], [1, 0], [64, 0.2]));
    const reply = await ai.transcribe(await fs.openAsBlob(file), {
      model: 'ggml-base.bin',
      filename: 'meeting.wav',
      language: 'de',
      timestamps: true
    });
    const sent = engines.calls(ROUTE);
    assert.equal(sent.length, 2);
    // Every sample arrives once: 660 seconds of them, with one header for each part.
    assert.equal(
      sent.reduce((sum, call) => sum + call.file.bytes - 44, 0),
      660 * 32_000
    );
    assert.equal(sent[1].language, 'de');
    assert.equal(reply.segments.length, 4);
    // Checked the moment the answer is here: a recording is someone's voice.
    assert.deepEqual(
      leftovers().filter(name => !before.has(name)),
      []
    );
  }));

test('a recording is gone by the time the caller hears that it failed', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async ai => {
    const before = new Set(leftovers());
    await assert.rejects(ai.transcribe(new Blob([SPOKEN]), { model: 'not-here.bin' }));
    await assert.rejects(ai.transcribe(new Blob(['not a recording']), { model: 'ggml-base.bin' }));
    assert.deepEqual(
      leftovers().filter(name => !before.has(name)),
      []
    );
  }));

test('a request cannot name a file on the server', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async (_ai, engines, server) => {
    const file = `${engines.dir}/private.wav`;
    fs.writeFileSync(file, SPOKEN);
    for (const audio of [file, { path: file, filename: 'private.wav' }]) {
      const reply = await fetch(`${server.url}/v1/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'stt', model: 'ggml-base.bin', input: { audio } })
      });
      assert.equal(reply.status, 400);
    }
    assert.deepEqual(engines.calls(ROUTE), []);
  }));

test('a caller who leaves stops the engine and leaves nothing behind', () =>
  withWhisper({ 'ggml-base.bin': { ...HELLO, slow: 600 } }, async (ai, engines) => {
    const before = new Set(leftovers());
    const leaving = new AbortController();
    const long = new Blob([recording([595, 0.2], [1, 0], [64, 0.2])]);
    const reply = ai.transcribe(long, { model: 'ggml-base.bin', signal: leaving.signal });
    while (!engines.calls(ROUTE).length) await new Promise(resolve => setTimeout(resolve, 20));
    leaving.abort();
    await assert.rejects(reply, { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(engines.calls(ROUTE).length, 1, 'the second part is never asked for');
    assert.deepEqual(
      leftovers().filter(name => !before.has(name)),
      []
    );
  }));

const SLOW = { ...HELLO, slow: 150 };
const modelsAsked = engines => engines.calls(ROUTE).map(({ model }) => model);

test('two recordings at once go to two copies of the model, and one alone never loads a second', () =>
  withWhisper({ 'ggml-base.bin': SLOW }, async (ai, engines) => {
    const ask = () => ai.transcribe(SPOKEN, { model: 'ggml-base.bin' });
    await ask();
    await ask();
    assert.deepEqual(new Set(modelsAsked(engines)), new Set(['ggml-base.bin']));
    const replies = await Promise.all([ask(), ask(), ask(), ask()]);
    assert.deepEqual(new Set(replies.map(({ text }) => text)), new Set(['Hello there. How are you?']));
    assert.equal(modelsAsked(engines).filter(model => model === 'ggml-base.bin~2').length, 2);
    // It is one model to everyone who asks.
    assert.deepEqual(
      (await ai.models()).map(({ id }) => id).filter(id => id.startsWith('ggml')),
      ['ggml-base.bin']
    );
    const [loaded, ...rest] = await ai.loaded();
    assert.deepEqual([loaded.model, loaded.copies, rest], ['ggml-base.bin', 2, []]);
    await ai.unload('ggml-base.bin');
    assert.deepEqual(await ai.loaded(), []);
  }));

test('stopping one of two recordings leaves the other running', () =>
  withWhisper({ 'ggml-base.bin': { ...HELLO, slow: 400 } }, async (ai, engines) => {
    for (const stopped of [0, 1]) {
      const leaving = [new AbortController(), new AbortController()];
      const before = engines.calls(ROUTE).length;
      const replies = leaving.map(({ signal }) => ai.transcribe(SPOKEN, { model: 'ggml-base.bin', signal }));
      while (engines.calls(ROUTE).length < before + 2) await new Promise(resolve => setTimeout(resolve, 20));
      leaving[stopped].abort();
      const ended = await Promise.allSettled(replies);
      assert.equal(ended[stopped].reason?.name, 'AbortError');
      assert.equal(ended[1 - stopped].value?.text, 'Hello there. How are you?');
    }
  }));

for (const dying of ['ggml-base.bin', 'ggml-base.bin~2'])
  test(`when ${dying} dies the other copy answers, and the model still shows as loaded`, () =>
    withWhisper({ 'ggml-base.bin': SLOW }, async (ai, engines, server) => {
      const ask = () => ai.transcribe(SPOKEN, { model: 'ggml-base.bin' });
      const [{ ran_on: usual }] = await Promise.all([ask(), ask()]);
      const listening = new AbortController();
      const stopped = [];
      const listener = (async () => {
        for await (const one of ai.stopped({ signal: listening.signal })) stopped.push(one);
      })().catch(() => undefined);
      await fetch(`${server.lemonade.host.url}/test/gone`, {
        method: 'POST',
        body: JSON.stringify({ model: dying, log: 'whisper-server exited', stays: true })
      });
      assert.deepEqual(
        (await ai.loaded()).map(({ model, copies }) => [model, copies]),
        [['ggml-base.bin', undefined]]
      );
      for (const { text, ran_on } of await Promise.all([ask(), ask(), ask()])) {
        assert.equal(text, 'Hello there. How are you?');
        assert.deepEqual([ran_on.device, ran_on.fallback_from], [usual.device, usual.fallback_from]);
      }
      await new Promise(resolve => setTimeout(resolve, 1_200));
      assert.deepEqual(stopped, []);
      listening.abort();
      await listener;
    }));

test('a second copy starts only when there is memory for it', async () => {
  const models = fs.mkdtempSync(`${os.tmpdir()}/ogai-e-models-`);
  const sizes = { 'small.bin': 1024, 'huge.bin': 4 * 2 ** 40 };
  const hears = { 'small.bin': SLOW, 'huge.bin': SLOW };
  await withWhisper(
    hears,
    async (ai, engines) => {
      for (const [file, size] of Object.entries(sizes)) {
        // Only its size is real: no disk is used.
        fs.writeFileSync(`${models}/${file}`, '');
        fs.truncateSync(`${models}/${file}`, size);
        await Promise.all([1, 2].map(() => ai.transcribe(SPOKEN, { model: file })));
      }
      assert.deepEqual([...new Set(modelsAsked(engines))].sort(), ['huge.bin', 'small.bin', 'small.bin~2']);
    },
    {},
    {},
    { chips: ['cpu'], models }
  );
});

test('with two cards, room for a second copy is looked for on the first, where speech runs', async () => {
  const models = fs.mkdtempSync(`${os.tmpdir()}/ogai-e-models-`);
  const hears = { 'full.bin': SLOW, 'room.bin': SLOW };
  for (const file of Object.keys(hears)) fs.writeFileSync(`${models}/${file}`, 'x');
  await withWhisper(
    hears,
    async (ai, engines) => {
      const program = `${engines.dir}/bin/llama/llama-server`;
      fs.mkdirSync(`${engines.dir}/bin/llama`, { recursive: true });
      const [full, room] = ['24000 MiB, 100', '24000 MiB, 23000'];
      for (const [file, cards] of [
        ['full.bin', [full, room]],
        ['room.bin', [room, full]]
      ]) {
        const lines = cards.map((memory, at) => `echo "  Vulkan${at}: Card ${at} (${memory} MiB free)"`);
        fs.writeFileSync(program, `#!/bin/sh\n${lines.join('\n')}\n`, { mode: 0o755 });
        await Promise.all([1, 2].map(() => ai.transcribe(SPOKEN, { model: file })));
      }
      assert.deepEqual([...new Set(modelsAsked(engines))].sort(), ['full.bin', 'room.bin', 'room.bin~2']);
    },
    {},
    {},
    { models }
  );
});

test('when a second copy does not fit, recordings take turns on the first', () => {
  const refuse = { vulkan: { model: '~2', log: 'out of memory' } };
  return withWhisper(
    { 'ggml-base.bin': SLOW },
    async (ai, engines) => {
      const ask = () => ai.transcribe(SPOKEN, { model: 'ggml-base.bin' });
      const replies = await Promise.all([ask(), ask(), ask()]);
      for (const { text } of replies) assert.equal(text, 'Hello there. How are you?');
      assert.deepEqual(new Set(modelsAsked(engines)), new Set(['ggml-base.bin']));
    },
    {},
    refuse
  );
});

test('a recording runs on the processor when asked, and on the graphics chip again after it', () =>
  withWhisper({ 'ggml-base.bin': HELLO }, async ai => {
    const on = async asked => (await ai.transcribe(SPOKEN, { model: 'ggml-base.bin', ...asked })).ran_on;
    const cpu = await on({ device: 'cpu', provider: { allow_fallbacks: true } });
    assert.deepEqual([cpu.device, cpu.fallback_from], ['cpu', []]);
    assert.equal((await on({ device: 'vulkan' })).device, 'vulkan');
    assert.equal((await on({})).device, 'vulkan', 'the best chip when none is named');
  }));

test("a Mac's Whisper runs on the processor when asked, by the one program it has", () =>
  withWhisper(
    { 'ggml-base.bin': HELLO },
    async (ai, engines) => {
      const on = async asked => (await ai.transcribe(SPOKEN, { model: 'ggml-base.bin', ...asked })).ran_on.device;
      assert.equal(await on({ device: 'cpu', provider: { allow_fallbacks: true } }), 'cpu');
      assert.equal(await on({}), 'metal');
      const [cpu, metal] = engines.calls('/api/v1/load');
      assert.deepEqual([cpu.whispercpp_backend, cpu.whispercpp_args], ['metal', '-ng']);
      assert.deepEqual([metal.whispercpp_backend, metal.whispercpp_args], ['metal', undefined]);
    },
    {},
    {},
    { chips: ['metal'] }
  ));
