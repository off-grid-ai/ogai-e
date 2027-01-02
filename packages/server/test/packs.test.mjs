import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { c as tarCreate } from 'tar';
import { addonInstalled, ensureAddon, ensurePack, packChip, readManifest } from '../dist/index.js';

/** A real engine pack: engine.json, engine/engine.json, a program and a library link, as .tar.zst. */
async function makePack(dir) {
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'engine', 'bin', 'llama'), { recursive: true });
  fs.writeFileSync(path.join(src, 'engine.json'), JSON.stringify({ id: 'ogai-test', version: 'v1' }));
  fs.writeFileSync(path.join(src, 'engine', 'engine.json'), JSON.stringify({ backend: 'vulkan', models: [] }));
  fs.writeFileSync(path.join(src, 'engine', 'bin', 'llama', 'libggml.so.1.3.0'), 'lib');
  fs.symlinkSync('libggml.so.1.3.0', path.join(src, 'engine', 'bin', 'llama', 'libggml.so.1'));
  fs.writeFileSync(path.join(src, 'engine', 'lemond'), '#!/bin/sh\n', { mode: 0o755 });
  const archive = path.join(dir, 'pack.tar.zst');
  await pipeline(
    tarCreate({ cwd: src, portable: true }, ['engine.json', 'engine']),
    zlib.createZstdCompress(),
    fs.createWriteStream(archive)
  );
  const bytes = fs.readFileSync(archive);
  return { archive, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function serveFile(bytes) {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    const range = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    if (range) {
      const from = Number(range[1]);
      res.writeHead(206, { 'content-length': bytes.length - from });
      res.end(bytes.subarray(from));
    } else {
      res.writeHead(200, { 'content-length': bytes.length });
      res.end(bytes);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/pack.tar.zst`, server, count: () => requests };
}

test('a pack downloads, matches its SHA-256, unpacks with its links, and is reused after', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-pack-'));
  const pack = await makePack(dir);
  const { url, server, count } = await serveFile(pack.bytes);
  const asset = { id: 'ogai-test', version: 'v1', url, sha256: pack.sha256, bytes: pack.bytes.length };
  const home = path.join(dir, 'home');
  const seen = [];
  const installed = await ensurePack(asset, home, (done, total) => seen.push([done, total]));
  assert.equal(installed.engineDir, path.join(home, 'engines', 'ogai-test-v1', 'engine'));
  assert.equal(fs.readlinkSync(path.join(installed.engineDir, 'bin', 'llama', 'libggml.so.1')), 'libggml.so.1.3.0');
  assert.ok(fs.statSync(path.join(installed.engineDir, 'lemond')).mode & 0o100);
  assert.deepEqual(seen.at(-1), [pack.bytes.length, pack.bytes.length]);
  await ensurePack(asset, home);
  assert.equal(count(), 1, 'an installed pack is not downloaded again');
  server.close();
});

test('a resumed download continues from the partial file and is checked end to end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-pack-'));
  const pack = await makePack(dir);
  const { url, server } = await serveFile(pack.bytes);
  const home = path.join(dir, 'home');
  const part = path.join(home, 'downloads', `${pack.sha256}.tar.zst.part`);
  fs.mkdirSync(path.dirname(part), { recursive: true });
  fs.writeFileSync(part, pack.bytes.subarray(0, Math.floor(pack.bytes.length / 2)));
  const installed = await ensurePack(
    { id: 'ogai-test', version: 'v1', url, sha256: pack.sha256, bytes: pack.bytes.length },
    home
  );
  assert.ok(fs.existsSync(path.join(installed.engineDir, 'engine.json')));
  server.close();
});

test('a connection that drops halfway is waited out, and the download carries on from there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-pack-'));
  const pack = await makePack(dir);
  const half = Math.floor(pack.bytes.length / 2);
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.headers.range);
    if (asked.length === 1) {
      res.writeHead(200, { 'content-length': pack.bytes.length });
      res.write(pack.bytes.subarray(0, half), () => setTimeout(() => res.destroy(), 100));
      return;
    }
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range)[1]);
    res.writeHead(206, { 'content-length': pack.bytes.length - from });
    res.end(pack.bytes.subarray(from));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/pack.tar.zst`;
  const asset = { id: 'ogai-test', version: 'v1', url, sha256: pack.sha256, bytes: pack.bytes.length };
  const said = [];
  const installed = await ensurePack(asset, path.join(dir, 'home'), undefined, why => said.push(why));
  assert.ok(fs.existsSync(path.join(installed.engineDir, 'engine.json')));
  assert.deepEqual(asked, [undefined, `bytes=${half}-`], 'it asks only for the rest');
  assert.ok(
    said.some(why => /keeps trying by itself/.test(why ?? '')),
    'it says that it is waiting'
  );
  assert.equal(said.at(-1), undefined, 'and that the wait is over');
  server.close();
});

test('a pack whose bytes do not match its SHA-256 is refused and deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-pack-'));
  const pack = await makePack(dir);
  const { url, server } = await serveFile(pack.bytes);
  const home = path.join(dir, 'home');
  const asset = { id: 'ogai-test', version: 'v1', url, sha256: 'a'.repeat(64), bytes: pack.bytes.length };
  await assert.rejects(ensurePack(asset, home), /Checksum mismatch/);
  assert.equal(fs.existsSync(path.join(home, 'engines', 'ogai-test-v1')), false);
  assert.deepEqual(fs.readdirSync(path.join(home, 'downloads')), []);
  server.close();
});

test('an archive with a path outside its folder is refused and leaves nothing behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-pack-'));
  const src = path.join(dir, 'a', 'b');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'evil.txt'), 'x');
  const archive = path.join(dir, 'evil.tar.zst');
  await pipeline(
    tarCreate({ cwd: src, preservePaths: true }, ['../evil.txt']),
    zlib.createZstdCompress(),
    fs.createWriteStream(archive)
  );
  const bytes = fs.readFileSync(archive);
  const { url, server } = await serveFile(bytes);
  const home = path.join(dir, 'home');
  const asset = {
    id: 'ogai-evil',
    version: 'v1',
    url,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length
  };
  await assert.rejects(ensurePack(asset, home), /outside its folder/);
  assert.equal(fs.existsSync(path.join(home, 'engines', 'evil.txt')), false);
  assert.equal(fs.existsSync(path.join(home, 'engines', 'ogai-evil-v1.unpacking')), false);
  server.close();
});

test('the pack for each machine', () => {
  assert.equal(packChip('darwin', 'arm64', null), 'metal');
  assert.equal(packChip('darwin', 'x64', null), 'cpu', 'an Intel Mac runs on the processor');
  assert.equal(packChip('linux', 'x64', '595.112.07'), 'cuda');
  assert.equal(packChip('linux', 'x64', '470.10'), 'vulkan', 'a driver too old for CUDA 12 gets Vulkan');
  assert.equal(packChip('linux', 'x64', null), 'vulkan');
  assert.equal(packChip('win32', 'x64', '595.00'), 'vulkan', 'Windows ships the Vulkan pack');
});

test('the shipped packs.json is a valid manifest', () => {
  const manifest = readManifest(new URL('../packs.json', import.meta.url).pathname);
  for (const pack of Object.values(manifest.packs)) assert.match(pack.url, /^https:\/\//);
});

test('an add-on downloads on demand, lands its folders in the pack whole, and is not fetched again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-addon-'));
  const pack = await makePack(dir);
  const base = await serveFile(pack.bytes);
  const src = path.join(dir, 'addon');
  fs.mkdirSync(path.join(src, 'engine', 'bin', 'koko'), { recursive: true });
  fs.mkdirSync(path.join(src, 'engine', 'models', 'kokoro-onnx'), { recursive: true });
  fs.writeFileSync(path.join(src, 'engine', 'bin', 'koko', 'koko'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(src, 'engine', 'bin', 'koko', 'libonnxruntime.so.1.32.0'), 'lib');
  fs.symlinkSync('libonnxruntime.so.1.32.0', path.join(src, 'engine', 'bin', 'koko', 'libonnxruntime.so.1'));
  fs.writeFileSync(path.join(src, 'engine', 'models', 'kokoro-onnx', 'index.json'), '{}');
  const archive = path.join(dir, 'addon.tar.zst');
  await pipeline(
    tarCreate({ cwd: src, portable: true }, ['engine']),
    zlib.createZstdCompress(),
    fs.createWriteStream(archive)
  );
  const bytes = fs.readFileSync(archive);
  const addonServer = await serveFile(bytes);
  const addon = {
    url: addonServer.url,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    folders: ['bin/koko', 'models/kokoro-onnx']
  };
  const asset = {
    id: 'ogai-test',
    version: 'v1',
    url: base.url,
    sha256: pack.sha256,
    bytes: pack.bytes.length,
    addons: { voice: addon }
  };
  const home = path.join(dir, 'home');
  const installed = await ensurePack(asset, home);
  assert.equal(addonInstalled(installed, 'voice'), false);
  assert.equal(fs.existsSync(path.join(installed.engineDir, 'bin', 'koko')), false, 'the base install leaves it out');
  await ensureAddon(installed, 'voice', home);
  assert.equal(addonInstalled(installed, 'voice'), true);
  assert.equal(
    fs.readlinkSync(path.join(installed.engineDir, 'bin', 'koko', 'libonnxruntime.so.1')),
    'libonnxruntime.so.1.32.0'
  );
  assert.ok(fs.existsSync(path.join(installed.engineDir, 'models', 'kokoro-onnx', 'index.json')));
  assert.ok(fs.existsSync(path.join(installed.engineDir, 'lemond')), 'the pack itself is untouched');
  await ensureAddon(installed, 'voice', home);
  assert.equal(addonServer.count(), 1, 'an installed add-on is not downloaded again');

  // One that belongs with the pack comes with it, counted as one download.
  const together = { ...asset, addons: { voice: { ...addon, withPack: true } } };
  const seen = [];
  const whole = await ensurePack(together, path.join(dir, 'home2'), (done, total) => seen.push([done, total]));
  assert.equal(addonInstalled(whole, 'voice'), true);
  const both = pack.bytes.length + bytes.length;
  assert.deepEqual(seen.at(-1), [both, both]);
  assert.ok(seen.every(([, total]) => total === both));
  // A pack that was installed before its part arrived gets the part the next time.
  await ensurePack(together, home);
  assert.equal(addonServer.count(), 2, 'the same part is in place already');
  fs.rmSync(path.join(home, 'engines', 'ogai-test-v1', '.addon-voice'));
  assert.equal(addonInstalled(await ensurePack(together, home), 'voice'), true);
  base.server.close();
  addonServer.server.close();
});

test('an add-on whose folders reach outside engine/ is refused when the manifest is read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-addon-'));
  const file = path.join(dir, 'packs.json');
  const sha = 'a'.repeat(64);
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      packs: {
        'linux-x64-cuda': {
          id: 'ogai-cuda',
          version: 'v1',
          url: 'x',
          sha256: sha,
          bytes: 1,
          addons: { voice: { url: 'y', sha256: sha, bytes: 1, folders: ['../bin'] } }
        }
      }
    })
  );
  assert.throws(() => readManifest(file), /add-on voice/);
});
