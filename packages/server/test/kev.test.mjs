// Kev models, end to end: the SDK, the server and a stand-in for Kev's Python that answers as Kev does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { Ogai } from '../../sdk-js/dist/index.js';
import { kevRunsHere, kevToFetch, serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';
import { CHECK_REPORTS } from './reports-off.mjs';

/** Kev's Python: it says its chip, then prefers the answer that has the word from the context in it. */
const PYTHON = `#!${process.execPath}
${CHECK_REPORTS}
const fs = require('node:fs');
const http = require('node:http');
const args = process.argv.slice(3);
const after = flag => args[args.indexOf(flag) + 1];
const log = line => fs.appendFileSync(__dirname + '/calls.log', JSON.stringify(line) + '\\n');
log({ started: process.pid, run: after('--run'), base: after('--base'), device: after('--device') });
process.stdin.resume().on('end', () => process.exit(0));
if (fs.existsSync(after('--run') + '/broken')) { console.error('torch: CUDA out of memory'); process.exit(1); }
if (fs.existsSync(after('--run') + '/crashes')) {
  console.error('Current thread 0x00007e4c172b4780 (most recent call first):');
  process.kill(process.pid, 'SIGSEGV');
}
const device = after('--device') === 'cuda' ? 'cuda' : 'cpu';
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk)).on('end', () => {
    if (req.url === '/v1/models') return res.end('{}');
    const { state, questions } = JSON.parse(Buffer.concat(chunks));
    const { criteria, instructions } = questions.decision;
    log({ asked: instructions });
    const raw = Object.entries(criteria).map(([name, text]) => [name, text.includes(state.context) ? 6 : 1]);
    const all = raw.reduce((sum, [, value]) => sum + value, 0);
    const probabilities = Object.fromEntries(raw.map(([name, value]) => [name, value / all]));
    res.end(JSON.stringify({ answers: { decision: { choice: 'option_0', probabilities } } }));
  });
}).listen(Number(after('--port')), '127.0.0.1', () => console.log(JSON.stringify({ kev: { device } })));
`;

function kevIn(dir) {
  const python = path.join(dir, 'bin', 'kev-runtime', 'python', 'bin');
  fs.mkdirSync(python, { recursive: true });
  fs.writeFileSync(path.join(python, 'python3'), PYTHON, { mode: 0o755 });
  const model = name => {
    const main = path.join(dir, name, 'checkpoint');
    const base = path.join(dir, name, 'base');
    for (const [folder, files] of [
      [main, ['head.pt', 'adapter_model.safetensors']],
      [base, ['config.json', 'tokenizer.json']]
    ]) {
      fs.mkdirSync(folder, { recursive: true });
      for (const file of files) fs.writeFileSync(path.join(folder, file), 'x');
    }
    return { main, base };
  };
  const log = () =>
    fs
      .readFileSync(path.join(python, 'calls.log'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
  return { model, log, starts: () => log().filter(({ started }) => started) };
}

async function withKev(work) {
  const engines = fakeEngines();
  const kev = kevIn(engines.dir);
  const start = async () => {
    const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
    return { server, ai: new Ogai({ baseURL: server.url }) };
  };
  let { server, ai } = await start();
  try {
    await work({
      ai,
      kev,
      async restart() {
        await server.stop();
        ({ server, ai } = await start());
        return ai;
      }
    });
  } finally {
    await server.stop();
    fs.rmSync(engines.dir, { recursive: true, force: true });
  }
}

const alive = pid => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const pull = (ai, name, checkpoints) => ai.pull(name, { recipe: 'kev', checkpoints });
const BUTTONS = ['Print this page', 'Sign in', 'Help', ...Array.from({ length: 10 }, (_, i) => `Row ${i}`)];

test('a Kev model picks one of any number of answers, and says where it ran', () =>
  withKev(async ({ ai, kev }) => {
    await pull(ai, 'kev-4b', kev.model('kev-4b'));
    const { items, ran_on } = await ai.label('Which button?', BUTTONS, { text: 'Sign in', model: 'kev-4b' });
    assert.equal(items.length, 13);
    assert.deepEqual([items[0].label, items[0].index], ['Sign in', 1]);
    assert.ok(Math.abs(items.reduce((sum, { score }) => sum + score, 0) - 1) < 1e-9);
    assert.deepEqual([ran_on.runtime, ran_on.device, ran_on.fallback_from], ['kev', 'cpu', []]);
    await ai.label('And now?', BUTTONS, { text: 'Help', model: 'kev-4b' });
    assert.equal(kev.starts().length, 1);
    assert.equal(kev.log().at(-1).asked, 'And now?');
  }));

test('a Kev model is listed for labels only, and is still there after a restart', () =>
  withKev(async ({ ai, kev, restart }) => {
    const folders = kev.model('kev-4b');
    await pull(ai, 'kev-4b', folders);
    ai = await restart();
    const listed = (await ai.models()).find(({ id }) => id === 'kev-4b');
    assert.deepEqual(listed.types, ['label']);
    assert.equal((await ai.label('Which?', ['a', 'b'], { text: 'b', model: 'kev-4b' })).items[0].label, 'b');
    assert.deepEqual([kev.starts()[0].run, kev.starts()[0].base], [folders.main, folders.base]);
  }));

test('a Kev model loads on the chip asked for, is told as loaded, and gives its memory back', () =>
  withKev(async ({ ai, kev }) => {
    await pull(ai, 'kev-4b', kev.model('kev-4b'));
    await pull(ai, 'kev-9b', kev.model('kev-9b'));
    const loaded = await ai.load('kev-4b', { device: 'cuda' });
    assert.deepEqual([loaded.model, loaded.runtime, loaded.device], ['kev-4b', 'kev', 'cuda']);
    assert.ok((await ai.loaded()).some(({ model }) => model === 'kev-4b'));
    const [first] = kev.starts();
    await ai.label('Which?', ['a', 'b'], { text: 'b', model: 'kev-9b' });
    assert.equal(alive(first.started), false);
    await ai.unload('kev-9b');
    assert.equal(alive(kev.starts().at(-1).started), false);
    assert.ok(!(await ai.loaded()).some(({ runtime }) => runtime === 'kev'));
  }));

test('a chip Kev can not use is said, and refused when nothing else is allowed', () =>
  withKev(async ({ ai, kev }) => {
    await pull(ai, 'kev-4b', kev.model('kev-4b'));
    const ask = more => ai.label('Which?', ['a', 'b'], { text: 'b', model: 'kev-4b', ...more });
    const { ran_on } = await ask({ provider: { prefer_devices: ['metal'] } });
    assert.equal(ran_on.device, 'cpu');
    assert.match(ran_on.fallback_from[0].reason, /can't use metal/);
    await assert.rejects(ask({ device: 'metal' }), { status: 409 });
    await assert.rejects(ask({ device: 'intel-npu' }), { status: 422 });
    const loaded = await ai.load('kev-4b', { device: 'vulkan', allow_fallbacks: true });
    assert.equal(loaded.device, 'cpu');
    assert.match(loaded.fallback_from[0].reason, /can't use vulkan/);
    await assert.rejects(ai.load('kev-4b', { device: 'metal' }), { status: 409 });
    await assert.rejects(ai.load('kev-4b', { device: 'vulkan' }), { status: 422 });
  }));

test('a Kev model that dies is started again, and one that can not start says why', () =>
  withKev(async ({ ai, kev }) => {
    await pull(ai, 'kev-4b', kev.model('kev-4b'));
    const ask = model => ai.label('Which?', ['a', 'b'], { text: 'b', model });
    await ask('kev-4b');
    const { started } = kev.starts()[0];
    process.kill(started, 'SIGKILL');
    while (alive(started)) await new Promise(resolve => setTimeout(resolve, 10));
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await ask('kev-4b')).items[0].label, 'b');
    const broken = kev.model('kev-9b');
    fs.writeFileSync(path.join(broken.main, 'broken'), '');
    await pull(ai, 'kev-9b', broken);
    for (const start of [() => ask('kev-9b'), () => ai.load('kev-9b')])
      await assert.rejects(start(), error => {
        assert.match(error.message, /kev-9b did not start: it stopped \(exit 1\)\. .*out of memory/);
        assert.equal(error.code, 'model_load_error');
        assert.equal(error.body.error.cause, 'out_of_memory');
        return true;
      });
  }));

test('a Kev model that crashes as it loads says so in plain words', { skip: process.platform === 'win32' }, () =>
  withKev(async ({ ai, kev }) => {
    const model = kev.model('kev-4b');
    fs.writeFileSync(path.join(model.main, 'crashes'), '');
    await pull(ai, 'kev-4b', model);
    await assert.rejects(ai.load('kev-4b'), {
      message: 'kev-4b did not start: it crashed while loading, and its files may be damaged.'
    });
  })
);

test('a Kev model needs both its folders, whole', () =>
  withKev(async ({ ai, kev }) => {
    const { main, base } = kev.model('kev-4b');
    await assert.rejects(pull(ai, 'kev-4b', { main }), { status: 400 });
    fs.rmSync(path.join(main, 'head.pt'));
    await assert.rejects(pull(ai, 'kev-4b', { main, base }), /has no head\.pt/);
  }));

/** A store with Kev's runtime in it, in place of the real one. It holds the rest back until `release`. */
async function store(dir) {
  const from = path.join(dir, 'store');
  const python = path.join(from, 'kev-runtime', 'python', 'bin');
  fs.mkdirSync(python, { recursive: true });
  fs.writeFileSync(path.join(python, 'python3'), PYTHON, { mode: 0o755 });
  // Too random to pack small, so it arrives in many pieces.
  fs.writeFileSync(path.join(from, 'kev-runtime', 'library'), randomBytes(400_000));
  const archive = path.join(dir, 'runtime.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', from, 'kev-runtime']);
  const bytes = fs.readFileSync(archive);
  const asked = [];
  let release;
  const held = new Promise(resolve => (release = resolve));
  const server = http.createServer(async (req, res) => {
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    asked.push(start);
    res.writeHead(start ? 206 : 200);
    res.write(bytes.subarray(start, start + 200_000));
    await held;
    res.end(bytes.subarray(start + 200_000));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const list = path.join(dir, 'runtimes.json');
  const write = (sha256, more = {}) => {
    const url = `http://127.0.0.1:${server.address().port}/runtime.tar.gz`;
    const runtime = { version: 'v1', url, sha256, bytes: bytes.length, ...more };
    fs.writeFileSync(list, JSON.stringify({ [`${process.platform}-${process.arch}`]: runtime }));
  };
  write(createHash('sha256').update(bytes).digest('hex'));
  return { list, bytes: bytes.length, asked, release, write, close: () => server.close() };
}

test('a runtime made for NVIDIA cards is offered only where there is one, and one that is here already is used', async () => {
  const engines = fakeEngines();
  kevIn(engines.dir);
  const from = await store(engines.dir);
  from.write('0'.repeat(64), { requires: 'nvidia' });
  try {
    const here = path.join(engines.dir, 'bin', 'kev-runtime');
    const without = { runtimes: from.list, nvidia: false };
    assert.equal(kevRunsHere(engines.dir, without), true, 'it came with the engines');
    fs.rmSync(here, { recursive: true });
    assert.equal(kevRunsHere(engines.dir, without), false);
    assert.equal(kevToFetch(engines.dir, engines.home, without), 0);
    assert.equal(kevRunsHere(engines.dir, { ...without, nvidia: true }), true);
    assert.equal(kevToFetch(engines.dir, engines.home, { ...without, nvidia: true }), from.bytes);
  } finally {
    from.release();
    from.close();
  }
});

test("a computer without Kev's Python fetches it with the first model, once, and goes on after a stop", async () => {
  const engines = fakeEngines();
  const kev = kevIn(engines.dir);
  fs.rmSync(path.join(engines.dir, 'bin', 'kev-runtime'), { recursive: true });
  const from = await store(engines.dir);
  assert.equal(kevRunsHere(engines.dir, { runtimes: from.list }), true);
  const toFetch = () => kevToFetch(engines.dir, engines.home, { runtimes: from.list });
  assert.equal(toFetch(), from.bytes);
  const server = await serve({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    kev: { runtimes: from.list },
    log: () => {}
  });
  try {
    const ai = new Ogai({ baseURL: server.url });
    const model = { recipe: 'kev', checkpoints: kev.model('kev-4b') };
    const stop = new AbortController();
    await assert.rejects(ai.pull('kev-4b', model, { signal: stop.signal, onProgress: () => stop.abort() }), {
      name: 'AbortError'
    });
    from.release();
    const told = [];
    await ai.pull('kev-4b', model, { onProgress: progress => told.push(progress) });
    assert.deepEqual(told.at(-1), { phase: 'downloading', done: from.bytes, total: from.bytes });
    assert.equal(toFetch(), 0);
    assert.ok(from.asked[1] > 0, 'the second one goes on from where the first one stopped');
    assert.equal((await ai.label('Which?', ['a', 'b'], { text: 'b', model: 'kev-4b' })).items[0].label, 'b');
    await ai.pull('kev-9b', { recipe: 'kev', checkpoints: kev.model('kev-9b') });
    assert.equal(from.asked.length, 2);
  } finally {
    await server.stop();
    from.close();
    fs.rmSync(engines.dir, { recursive: true, force: true });
  }
});

test('a Kev runtime that is not the one asked for is never used', async () => {
  const engines = fakeEngines();
  const kev = kevIn(engines.dir);
  fs.rmSync(path.join(engines.dir, 'bin', 'kev-runtime'), { recursive: true });
  const from = await store(engines.dir);
  from.release();
  from.write('0'.repeat(64));
  const options = { engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} };
  const server = await serve({ ...options, kev: { runtimes: from.list } });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await assert.rejects(pull(ai, 'kev-4b', kev.model('kev-4b')), /Checksum mismatch/);
    assert.ok(!(await ai.models()).some(({ id }) => id === 'kev-4b'));
  } finally {
    await server.stop();
    from.close();
    fs.rmSync(engines.dir, { recursive: true, force: true });
  }
});
