/**
 * The NVIDIA pack, from a real HTTP server into a real folder: real hashes, real tar, and a script for the chat engine.
 * Only where the store is differs: its address leads to this computer.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { kevPythonIn, NvidiaPack, nvidiaPrograms } from '../dist/index.js';

const ORIGIN = 'https://runtime.getoffgridai.co';
const VERSION = 'test-v1';
const PACK_PATH = `/desktop/cuda/linux/${VERSION}.tar.gz`;
const realFetch = globalThis.fetch;
const offline = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

let root, packs, driver, server, asked, used;

/** Serves the pack. `range`: what a request for the rest gets. `whole`: how many of those get all of it, as a CDN cache
 *  miss does. `dropAfter`: the first answer ends after this many bytes. */
async function serve(bytes, { range = 'honest', whole = 0, dropAfter } = {}) {
  asked = [];
  server = http.createServer((req, res) => {
    const from = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1];
    asked.push(req.headers.range ?? null);
    const send = body => {
      if (dropAfter === undefined) return res.end(body);
      const cut = dropAfter;
      dropAfter = undefined;
      return res.write(body.subarray(0, cut), () => res.destroy());
    };
    if (from === undefined || whole-- > 0) {
      res.writeHead(200, { 'content-length': bytes.length });
      return send(bytes);
    }
    const start = Number(from);
    if (range === '416') return res.writeHead(416, { 'content-range': `bytes */${bytes.length}` }).end();
    const claimed = range === 'wrong' ? 0 : start;
    res.writeHead(206, {
      'content-range': `bytes ${claimed}-${bytes.length - 1}/${bytes.length}`,
      'content-length': bytes.length - start
    });
    return send(bytes.subarray(start));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const here = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = (url, init) => realFetch(String(url).replace(ORIGIN, here), init);
}

/** The pack's chat engine, as a script: `--list-devices` reports a CUDA card unless told not to. */
function archive({ speech = true, card = true } = {}) {
  const bin = path.join(root, 'source', 'bin');
  fs.mkdirSync(path.join(bin, 'llama-cuda'), { recursive: true });
  const devices = card ? '  CUDA0: Test GPU (8192 MiB, 8000 MiB free)\\n' : '';
  fs.writeFileSync(
    path.join(bin, 'llama-cuda', 'llama-server'),
    `#!/bin/sh\nprintf 'Available devices:\\n${devices}'\nexit 0\n`,
    { mode: 0o755 }
  );
  if (speech) {
    fs.mkdirSync(path.join(bin, 'onnx-cuda'), { recursive: true });
    for (const name of ['libcublasLt.so.13', 'libcudnn.so.9']) fs.writeFileSync(path.join(bin, 'onnx-cuda', name), 'x');
  }
  const file = path.join(root, 'source.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', file, '-C', path.join(root, 'source'), 'bin']).status, 0);
  return fs.readFileSync(file);
}

const assetOf = (bytes, more) => ({
  url: `${ORIGIN}${PACK_PATH}`,
  sha256: sha(bytes),
  bytes: bytes.length,
  version: VERSION,
  ...more
});
const manifestFile = () => path.join(root, 'performance-packs.json');
const pin = (bytes, more) =>
  fs.writeFileSync(manifestFile(), JSON.stringify({ schemaVersion: 1, cuda: { linux: assetOf(bytes, more) } }));
const partOf = bytes => path.join(packs, `cuda-${VERSION}-${sha(bytes).slice(0, 12)}.tar.gz.part`);
/** Pins a pack whose first `size` bytes are on disk, as a download cut off part way leaves it. */
function half(bytes, size = Math.floor(bytes.length / 2)) {
  pin(bytes);
  fs.mkdirSync(packs, { recursive: true });
  fs.writeFileSync(partOf(bytes), bytes.subarray(0, size));
  return size;
}

/** The app starts: a fresh owner of the packs on this disk. */
const newPack = options =>
  new NvidiaPack({
    folders: () => [packs],
    manifest: () => (fs.existsSync(manifestFile()) ? manifestFile() : null),
    driver: () => driver,
    use: bin => (used = bin),
    platform: 'linux',
    arch: 'x64',
    ...options
  });

/** Starts the pack, and gives its status once it says `phase`. */
function reach(pack, phase, begin = () => pack.start()) {
  return new Promise((resolve, reject) => {
    pack.onChanged(status => {
      if (status.phase === phase) resolve(status);
      else if (status.phase === 'failed') reject(new Error(status.error));
    });
    begin();
  });
}

describe('the NVIDIA pack', { skip: process.platform !== 'linux' }, () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-nvidia-pack-'));
    packs = path.join(root, 'performance-packs');
    driver = { present: true, version: null };
    server = undefined;
    used = undefined;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('is not offered on arm64, without a pinned pack, or without an NVIDIA driver', () => {
    assert.equal(newPack().status().phase, 'unavailable');
    pin(archive());
    assert.equal(newPack({ arch: 'arm64' }).status().phase, 'unavailable');
    driver.present = false;
    assert.equal(newPack().status().phase, 'not-needed');
    assert.equal(newPack().start().phase, 'not-needed');
  });

  test('from anywhere but the store it is refused', () => {
    pin(archive(), { url: 'https://example.com/untrusted.tar.gz' });
    assert.equal(newPack().status().phase, 'unavailable');
  });

  test('is checked, unpacked, tried on the card and used', async () => {
    const bytes = archive();
    pin(bytes);
    await serve(bytes);
    const pack = newPack();
    let moved = 0;
    pack.onInstalled(() => moved++);
    assert.equal(pack.status().phase, 'available');
    const status = await reach(pack, 'installed');
    assert.equal(status.downloadedBytes, bytes.length);
    assert.equal(status.device, 'Test GPU');
    assert.deepEqual(asked, [null]);
    assert.equal(used, pack.bin);
    assert.equal(moved, 1);
    assert.deepEqual(nvidiaPrograms(used), { llama: { cuda: path.join(used, 'llama-cuda', 'llama-server') } });
    // Found by the next run of the app, and never downloaded again.
    assert.equal(newPack().start().phase, 'installed');
    assert.equal(asked.length, 1);
  });

  test('is not offered on a driver older than its floor, and an unreadable version is no reason to refuse', () => {
    pin(archive());
    driver.version = '515.65.01';
    const { phase, driver: have, minDriver } = newPack().status();
    assert.deepEqual([phase, have, minDriver], ['driver-too-old', '515.65.01', '525.60.13']);
    assert.equal(newPack().start().phase, 'driver-too-old');
    driver.version = 'unknown';
    assert.equal(newPack().status().phase, 'available');
  });

  test('a complete archive on disk installs without a download', async () => {
    const bytes = archive();
    half(bytes, bytes.length);
    await serve(bytes);
    assert.equal((await reach(newPack(), 'installed')).device, 'Test GPU');
    assert.deepEqual(asked, []);
  });

  test('starts over once after HTTP 416', async () => {
    const bytes = archive();
    half(bytes, 10);
    await serve(bytes, { range: '416' });
    await reach(newPack(), 'installed');
    assert.deepEqual(asked, ['bytes=10-', null]);
  });

  test('a part larger than the pack is replaced', async () => {
    const bytes = archive();
    half(bytes);
    fs.writeFileSync(partOf(bytes), Buffer.concat([bytes, Buffer.from('extra')]));
    await serve(bytes);
    await reach(newPack(), 'installed');
    assert.deepEqual(asked, [null]);
  });

  test('stays out of use when the card does not start with it', async () => {
    const bytes = archive({ card: false });
    pin(bytes);
    await serve(bytes);
    const pack = newPack();
    await assert.rejects(reach(pack, 'installed'), /GPU did not start/);
    assert.equal(pack.bin, null);
    assert.equal(used, undefined);
  });

  test('does not start without room for it on the drive', async () => {
    const bytes = archive();
    pin(bytes, { extractedBytes: 2 ** 52 });
    const pack = newPack();
    assert.ok(pack.status().needBytes > pack.status().freeBytes);
    await assert.rejects(reach(pack, 'installed'), /^Error: Needs [\d.]+ GB free on this drive; it has [\d.]+ GB\.$/);
  });

  test('waits for the internet and carries on by itself when it is back', async () => {
    const bytes = archive();
    pin(bytes);
    await serve(bytes);
    const served = globalThis.fetch;
    const failures = [offline(), new TypeError('terminated')];
    globalThis.fetch = async (...args) => {
      const failure = failures.shift();
      if (failure) throw failure;
      return served(...args);
    };
    const pack = newPack();
    const said = new Set();
    const done = await new Promise(resolve => {
      pack.onChanged(status => {
        if (status.waiting) said.add(`${status.phase}: ${status.waiting}`);
        if (status.phase === 'installed') resolve(status);
      });
      pack.start();
    });
    assert.ok(said.has('downloading: Waiting for the internet. It carries on by itself.'));
    assert.equal(done.waiting, undefined);
    assert.equal(done.error, undefined);
  });

  test('pauses at once while it waits for the internet', async () => {
    pin(archive());
    globalThis.fetch = async () => {
      throw offline();
    };
    const pack = newPack();
    await new Promise(resolve => {
      pack.onChanged(status => status.waiting && resolve());
      pack.start();
    });
    const paused = await reach(pack, 'paused', () => pack.pause());
    assert.equal(paused.waiting, undefined);
    assert.equal(paused.error, undefined);
  });

  test('with the wrong hash it is refused and its part removed', async () => {
    const bytes = archive();
    pin(bytes, { sha256: '0'.repeat(64) });
    await serve(bytes);
    await assert.rejects(reach(newPack(), 'installed'), /damaged/);
    assert.deepEqual(fs.readdirSync(packs), []);
  });

  test('a Linux pack without the CUDA speech libraries is refused', async () => {
    const bytes = archive({ speech: false });
    pin(bytes);
    await serve(bytes);
    await assert.rejects(reach(newPack(), 'installed'), /CUDA speech libraries/);
  });

  test('a part on disk shows as paused after a restart, and resumes from its last byte', async () => {
    const bytes = archive();
    const size = half(bytes);
    await serve(bytes);
    const pack = newPack();
    assert.equal(pack.status().phase, 'paused');
    assert.equal(pack.status().downloadedBytes, size);
    await reach(pack, 'installed');
    assert.deepEqual(asked, [`bytes=${size}-`]);
  });

  test('asks again when a resume gets the whole file, and keeps the part on disk', async () => {
    // A CDN cache miss answers `Range: bytes=N-` with 200 and the whole file. Writing that over the part threw away
    // 6.7 GB of a 7.3 GB pack on every resume.
    const bytes = archive();
    const size = half(bytes);
    await serve(bytes, { whole: 1 });
    await reach(newPack(), 'installed');
    assert.deepEqual(asked, [`bytes=${size}-`, `bytes=${size}-`]);
  });

  test('reads past the part on disk when the server never resumes', async () => {
    const bytes = archive();
    const size = half(bytes);
    await serve(bytes, { whole: 100 });
    await reach(newPack(), 'installed');
    assert.ok(asked.every(range => range === `bytes=${size}-`));
  });

  test('resumes by itself when the connection drops part way', async () => {
    const bytes = archive();
    pin(bytes);
    const cut = Math.floor(bytes.length / 3);
    await serve(bytes, { dropAfter: cut });
    await reach(newPack(), 'installed');
    assert.deepEqual(asked, [null, `bytes=${cut}-`]);
  });

  test('an answer with the wrong range is refused, and the part stays', async () => {
    const bytes = archive();
    const size = half(bytes);
    await serve(bytes, { range: 'wrong' });
    await assert.rejects(reach(newPack(), 'installed'), /invalid resume range/);
    assert.equal(fs.statSync(partOf(bytes)).size, size);
  });

  /** An older pack that works, with Kev's Python in it. */
  function olderPack() {
    const pack = path.join(packs, 'cuda-2026-10-13-v1-0123456789ab');
    const python = path.join(pack, 'bin', 'kev-runtime', 'python', 'bin', 'python3');
    fs.mkdirSync(path.dirname(python), { recursive: true });
    fs.writeFileSync(python, 'python');
    fs.writeFileSync(path.join(pack, 'verified.sha256'), 'x');
    return pack;
  }

  test('the older pack works until the one the store names is in, which then needs no click', async () => {
    const older = olderPack();
    const bytes = archive();
    await serve(bytes);
    const pack = newPack();
    pack.activate();
    assert.equal(used, path.join(older, 'bin'));
    await new Promise(resolve => {
      pack.onInstalled(resolve);
      pack.offer(assetOf(bytes));
      // Nobody is asked anything meanwhile: it says installed, and the older one is in use.
      assert.equal(pack.status().phase, 'installed');
      assert.equal(pack.bin, path.join(older, 'bin'));
    });
    assert.notEqual(pack.bin, path.join(older, 'bin'));
    assert.equal(used, pack.bin);
  });

  test('the pack the store names is only offered where there is none yet', async () => {
    const pack = newPack();
    pack.offer(assetOf(archive()));
    assert.equal(pack.status().phase, 'available');
    assert.equal(newPack().status().version, VERSION, 'it is remembered');
  });

  test('Kev’s Python stays when a newer pack comes without it and the older one is removed', async () => {
    const older = olderPack();
    const bytes = archive();
    pin(bytes);
    await serve(bytes);
    const pack = newPack();
    await new Promise(resolve => {
      pack.onInstalled(resolve);
      pack.start();
    });
    assert.ok(kevPythonIn(pack.kevRuntimes()).startsWith(older));
    const again = newPack();
    again.activate();
    assert.equal(fs.existsSync(older), false);
    const kept = path.join(packs, 'kev-runtime', 'python', 'bin', 'python3');
    assert.equal(kevPythonIn(again.kevRuntimes()), kept);
    // And once more: nothing removes it later.
    again.activate();
    assert.ok(fs.existsSync(kept));
  });

  test("an older pack's unfinished download is removed", () => {
    fs.mkdirSync(packs, { recursive: true });
    fs.writeFileSync(path.join(packs, 'cuda-2026-11-15-scribe-r1-d356061371d8.tar.gz.part'), 'half a download');
    newPack().activate();
    // The download is a file with no mark inside; treating it as a folder left it behind.
    assert.deepEqual(fs.readdirSync(packs), []);
  });

  test('a pack in an older place is found, and a new one goes in the newest', async () => {
    const older = olderPack();
    const local = path.join(root, 'local');
    const bytes = archive();
    pin(bytes);
    await serve(bytes);
    const pack = newPack({ folders: () => [local, packs] });
    assert.equal(pack.bin, path.join(older, 'bin'));
    await new Promise(resolve => {
      pack.onInstalled(resolve);
      pack.start();
    });
    assert.ok(pack.bin.startsWith(local));
  });
});

test('the engines of a Windows pack, whose Whisper has no suffix', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-nvidia-bin-'));
  const put = (...at) => {
    fs.mkdirSync(path.join(bin, at[0]), { recursive: true });
    fs.writeFileSync(path.join(bin, ...at), '');
    return { cuda: path.join(bin, ...at) };
  };
  const whisper = put('whisper', 'whisper-server.exe');
  const sd = put('sd-cuda', 'sd-server.exe');
  assert.deepEqual(nvidiaPrograms(bin, 'win32'), { whisper, sd });
  assert.deepEqual(nvidiaPrograms(null), {});
  fs.rmSync(bin, { recursive: true });
});
