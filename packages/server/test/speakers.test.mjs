// Who speaks when, through the real SDK and the real server; only the program under them is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';
import { CHECK_REPORTS } from './reports-off.mjs';

/** The program: one speaker for each second of the WAV it is given, in turns. It says when it starts and ends. */
const PROGRAM = `#!${process.execPath}
${CHECK_REPORTS}
const fs = require('node:fs');
const [wav, models] = process.argv.slice(2);
const log = line => fs.appendFileSync(__dirname + '/calls.log', line + '\\n');
const file = fs.readFileSync(wav);
log('start');
if (file.readInt16LE(44) === 7) { console.error('speaker-diarize: no such model'); process.exit(1); }
const seconds = (file.length - 44) / 32000;
if (file.toString('latin1', 0, 4) !== 'RIFF' || file.readUInt32LE(40) !== file.length - 44) process.exit(2);
const turns = Array.from({ length: seconds }, (_, at) => ({ start: at, end: at + 1, speaker: 'S' + (at % 2 + 1) }));
setTimeout(() => {
  log('end');
  console.log(JSON.stringify({ turns, voices: { S1: [1, 0], S2: [0, 1] }, models: fs.readdirSync(models) }));
}, 100);
`;

/** A 16 kHz mono WAV of so many seconds. */
function wav(seconds, sample = 0) {
  const size = seconds * 32_000;
  const file = Buffer.alloc(44 + size);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + size, 4);
  file.write('WAVEfmt ', 8);
  [16, 0x10001, 16_000, 32_000, 0x100002].forEach((value, i) => file.writeUInt32LE(value, 16 + 4 * i));
  file.write('data', 36);
  file.writeUInt32LE(size, 40);
  if (size) file.writeInt16LE(sample, 44);
  return file;
}

async function withSpeakers(use, { here = true } = {}) {
  const engines = fakeEngines();
  const dir = path.join(engines.dir, 'bin', 'speaker-diarize');
  if (here) {
    fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'speaker-diarize'), PROGRAM, { mode: 0o755 });
  }
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const log = () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n');
    await use(new Ogai({ baseURL: server.url }), log);
  } finally {
    await server.stop();
    fs.rmSync(engines.dir, { recursive: true, force: true });
  }
}

const listen = (ai, audio, more = {}) => ai.run({ type: 'label', model: 'speakers', input: { audio }, ...more });
const posix = { skip: process.platform === 'win32' };

test('a recording comes back as who spoke when, with how each person sounds', posix, () =>
  withSpeakers(async ai => {
    const { model, items, voices, ran_on } = await listen(ai, wav(3).toString('base64'));
    assert.equal(model, 'speakers');
    assert.deepEqual(items, [
      { label: 'S1', start: 0, end: 1 },
      { label: 'S2', start: 1, end: 2 },
      { label: 'S1', start: 2, end: 3 }
    ]);
    assert.deepEqual(voices, { S1: [1, 0], S2: [0, 1] });
    assert.deepEqual([ran_on.device, ran_on.fallback_from], ['cpu', []]);
  })
);

test('a long recording is sent off the disk, and needs no model named', posix, () =>
  withSpeakers(async ai => {
    const file = await fs.openAsBlob(await saved(wav(1200)));
    const { items } = await ai.run({ type: 'label', input: { audio: file } });
    assert.equal(items.length, 1200);
  })
);

test('two recordings are listened to one after the other', posix, () =>
  withSpeakers(async (ai, log) => {
    const audio = wav(1).toString('base64');
    await Promise.all([listen(ai, audio), listen(ai, audio)]);
    assert.deepEqual(log(), ['start', 'end', 'start', 'end']);
  })
);

test('what can not be done is refused with the reason', posix, async () => {
  const audio = wav(1).toString('base64');
  await withSpeakers(async ai => {
    await assert.rejects(ai.run({ type: 'label', model: 'speakers', input: { text: 'hello' } }), /send a recording/);
    await assert.rejects(listen(ai, wav(0).toString('base64')), /empty/);
    await assert.rejects(listen(ai, audio, { device: 'cuda' }), /only runs on the processor/);
    await assert.rejects(listen(ai, wav(1, 7).toString('base64')), /could not be read: .*no such model/);
    const { ran_on } = await listen(ai, audio, { device: 'cuda', provider: { allow_fallbacks: true } });
    assert.equal(ran_on.device, 'cpu');
  });
  await withSpeakers(ai => assert.rejects(listen(ai, audio), /can not tell the people/), { here: false });
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-speakers-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
async function saved(bytes) {
  const file = path.join(scratch, 'meeting.wav');
  await fs.promises.writeFile(file, bytes);
  return file;
}
