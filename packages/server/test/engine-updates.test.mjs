/**
 * The engine updater against a real HTTP store and a real data folder. Only the store is local: it serves a signed index
 * and content-addressed files exactly as the runtime store does.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeEngineRoots,
  createEngineUpdater,
  downgradesShippedEngine,
  engineAnswered,
  engineBuildOf,
  engineFolderIn,
  enginesToInstall,
  leaveFailedEngine,
  newerEngineFolder,
  readEngineRecord,
  supplyVcRuntime,
  writeEngineRecord
} from '../dist/index.js';

// The engines here are shell scripts.
const windows = process.platform === 'win32';
const sha = data => createHash('sha256').update(data).digest('hex');
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const RUNTIME = Buffer.from('cuda runtime library bytes');
const engineScript = (version, exitCode = 0) =>
  Buffer.from(`#!/bin/sh\necho "version: ${version}"\nexit ${exitCode}\n`);

let server, base, routes, requested, dataDir, packBin, enabled, stalledFile, used;

const fileRequests = () => requested.filter(url => url.startsWith('/files/'));
const engines = (...names) => path.join(dataDir, 'engines', ...names);

/** A file of an engine, which the store then serves. */
function file(name, body, mode) {
  routes.set(`/files/${sha(body)}`, body);
  return { path: name, sha256: sha(body), size: body.length, ...(mode ? { mode } : {}) };
}

function publishReleases(releases, signWith = keys.privateKey) {
  const index = Buffer.from(JSON.stringify({ schemaVersion: 1, platform: 'linux', engines: releases }));
  routes.set('/index.json', index);
  routes.set('/index.json.sig', Buffer.from(sign(null, index, signWith).toString('base64')));
}

/** Publishes the CUDA chat engine at this version. */
function publish(version, { body = engineScript(version), signWith } = {}) {
  routes = new Map();
  publishReleases(
    [
      {
        id: 'llama-cuda',
        version,
        smokeTest: 'llama-cuda/llama-server',
        files: [file('llama-cuda/llama-server', body, 0o755), file('cuda-runtime/libcudart.so.12', RUNTIME)],
        links: [{ path: 'llama-cuda/libllama.so', target: 'llama-server' }]
      }
    ],
    signWith
  );
}

/** One of our engine folders, as the store lists it. */
function ourEngine(id, version, more = {}) {
  const config = Buffer.from(JSON.stringify({ backend: id.replace('ogai-', ''), models: [], version }));
  return {
    id,
    version,
    smokeTest: 'engine/lemond',
    files: [file('engine/engine.json', config), file('engine/lemond', engineScript(version), 0o755)],
    ...more
  };
}

const updater = options =>
  createEngineUpdater({
    platform: 'linux',
    dataDir: () => dataDir,
    appVersion: () => '0.0.56',
    enabled: () => enabled,
    setEnabled: value => (enabled = value),
    hasNvidiaGpu: () => true,
    packBin: () => packBin || null,
    use: roots => (used = roots),
    indexUrl: () => `${base}/index.json`,
    fileUrl: hash => `${base}/files/${hash}`,
    publicKey,
    ...options
  });

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-updates-'));
  packBin = path.join(dataDir, 'pack', 'bin');
  fs.mkdirSync(path.join(packBin, 'cuda-runtime'), { recursive: true });
  fs.writeFileSync(path.join(packBin, 'cuda-runtime', 'libcudart.so.12'), RUNTIME);
  enabled = true;
  stalledFile = null;
  requested = [];
  used = undefined;
  routes = new Map();
  server = http.createServer((req, res) => {
    requested.push(req.url);
    const body = routes.get(req.url);
    if (!body) return void res.writeHead(404).end();
    if (stalledFile && req.url.startsWith('/files/')) {
      if (stalledFile === 'body') {
        res.writeHead(200, { 'content-length': body.length });
        res.write(body.subarray(0, 1));
      }
      return;
    }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('no CUDA engine is downloaded when the NVIDIA pack was not installed', async () => {
  packBin = '';
  publish('b11551');
  assert.deepEqual((await updater().check()).installed, {});
  assert.deepEqual(fileRequests(), []);
});

for (const stage of ['headers', 'body'])
  test(`an update recovers after a file stalls at ${stage}`, { skip: windows }, async () => {
    publish('b11551');
    stalledFile = stage;
    const updates = updater({ fileIdleTimeoutMs: 150 });
    const status = await updates.check();
    assert.equal(status.phase, 'failed');
    assert.match(status.error, /stalled/);
    assert.deepEqual(fs.readdirSync(engines('files')), []);
    stalledFile = null;
    assert.deepEqual((await updates.check()).installed, { 'llama-cuda': 'b11551' });
  });

test(
  'a full disk is a failed update, and it installs once there is room',
  { skip: !fs.existsSync('/dev/full') },
  async () => {
    const body = engineScript('b11551');
    publish('b11551');
    // /dev/full refuses every write with the real "no space left on device" error.
    fs.mkdirSync(engines('files'), { recursive: true });
    fs.symlinkSync('/dev/full', engines('files', `${sha(body)}.partial`));
    const updates = updater();
    const status = await updates.check();
    assert.equal(status.phase, 'failed');
    assert.match(status.error, /ENOSPC/);
    assert.deepEqual((await updates.check()).installed, { 'llama-cuda': 'b11551' });
  }
);

test(
  'a store llama.cpp older than the one the app ships is never installed or run ahead of it',
  { skip: windows },
  async () => {
    publish('b11551');
    assert.deepEqual((await updater().check()).installed, { 'llama-cuda': 'b11551' });
    // The app was updated to one that ships a newer llama.cpp: the store's older one stays out of the way.
    const newer = updater({ shippedPins: { llama: 'b13741-ogai1' } });
    assert.deepEqual(newer.activeRoots(), []);
    assert.equal((await newer.check()).phase, 'up-to-date');
    assert.deepEqual(newer.activeRoots(), []);
  }
);

test(
  'a stock llama.cpp never goes ahead of the fork build the app ships, even a newer one',
  { skip: windows },
  async () => {
    publish('b13743');
    const fork = updater({ shippedPins: { llama: 'b13741-ogai1' } });
    assert.deepEqual((await fork.check()).installed, {});
    assert.deepEqual(fork.activeRoots(), []);
    publish('b13750-ogai1');
    assert.deepEqual((await fork.check()).installed, { 'llama-cuda': 'b13750-ogai1' });
    assert.equal(fork.activeRoots().length, 1);
  }
);

test(
  'a signed engine installs, reuses the pack’s identical files, and is searched first',
  { skip: windows },
  async () => {
    publish('b11551');
    const updates = updater();
    const status = await updates.check();
    assert.equal(status.phase, 'up-to-date');
    assert.deepEqual(status.installed, { 'llama-cuda': 'b11551' });
    const folder = engines('linux-llama-cuda-b11551');
    assert.deepEqual(updates.activeRoots(), [folder]);
    assert.deepEqual(used, [folder]);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'cuda-runtime', 'libcudart.so.12')), RUNTIME);
    assert.equal(fs.readlinkSync(path.join(folder, 'llama-cuda', 'libllama.so')), 'llama-server');
    assert.ok(fs.statSync(path.join(folder, 'llama-cuda', 'llama-server')).mode & 0o111);
    // The runtime library already sat in the pack, so only the engine itself was downloaded.
    assert.deepEqual(fileRequests(), [`/files/${sha(engineScript('b11551'))}`]);
  }
);

test('an engine is named by its store folder, or by the pin the app shipped it at', () => {
  const pins = { llama: 'b13741-ogai1', openvino: 'b13700' };
  const root = path.join('/data', 'engines', 'linux-llama-cuda-b11551');
  const name = program => engineBuildOf(path.join(...program), [root], pins);
  assert.equal(name([root, 'llama-server']), 'llama-cuda-b11551');
  assert.equal(name(['/app', 'llama', 'llama-server']), 'llama-b13741-ogai1');
  assert.equal(name(['/app', 'llama-openvino', 'llama-server.exe']), 'llama-openvino-b13700');
  assert.equal(name(['/app', 'tools', 'helper']), 'app');
});

test('our one-core engines install as one folder, reusing the pack’s CUDA libraries', { skip: windows }, async () => {
  const cuda = ourEngine('ogai-cuda', 'b13705-ogai2', { requires: 'nvidia' });
  cuda.files.push(file('engine/bin/cuda-runtime/libcudart.so.12', RUNTIME));
  publishReleases([cuda]);
  assert.equal(engineFolderIn([]), undefined);
  assert.deepEqual((await updater().check()).installed, { 'ogai-cuda': 'b13705-ogai2' });
  const folder = engines('linux-ogai-cuda-b13705-ogai2', 'engine');
  assert.equal(engineFolderIn(used), folder);
  // The CUDA library came from the pack: it is in place, and was never asked for.
  assert.deepEqual(fs.readFileSync(path.join(folder, 'bin', 'cuda-runtime', 'libcudart.so.12')), RUNTIME);
  assert.ok(!requested.includes(`/files/${sha(RUNTIME)}`));
});

test(
  'an on-demand engine waits until a person adds it, even with updates off, and updates after',
  { skip: windows },
  async () => {
    const serve = version => {
      publishReleases([ourEngine('ogai-metal', version, { onDemand: true })]);
      return `/files/${sha(engineScript(version))}`;
    };
    const first = serve('lemonade-1');
    const updates = updater();
    assert.deepEqual((await updates.check()).installed, {});
    assert.ok(!requested.includes(first));

    enabled = false;
    const seen = [];
    let waited = false;
    // A store check is still running when the person presses Add: the add says it waits, then goes on.
    const checking = updates.check();
    await updates.add(
      'ogai-metal',
      percent => seen.push(percent),
      () => (waited = true)
    );
    await checking;
    assert.ok(waited);
    assert.deepEqual(updates.status().installed, { 'ogai-metal': 'lemonade-1' });
    assert.equal(seen.at(-1), 100);
    assert.equal(engineFolderIn(used), engines('linux-ogai-metal-lemonade-1', 'engine'));

    enabled = true;
    serve('lemonade-2');
    assert.deepEqual((await updates.check()).installed, { 'ogai-metal': 'lemonade-2' });
  }
);

test('an Intel Mac stays on the engines that came with the app: the store’s are for Apple silicon', async () => {
  publish('b11551');
  const intel = updater({ platform: 'darwin', arch: 'x64', hasNvidiaGpu: () => false, packBin: () => null });
  assert.equal((await intel.check()).phase, 'unsupported');
  assert.deepEqual(requested, []);
  // A profile moved over from an Apple silicon Mac brings that Mac's engines with it.
  const folder = 'darwin-ogai-metal-r1';
  fs.mkdirSync(engines(folder), { recursive: true });
  writeEngineRecord(engines(), { platform: 'darwin', engines: { 'ogai-metal': { version: 'r1', folder } } });
  assert.deepEqual(intel.activeRoots(), []);
});

test('adding an engine the store does not have says so', async () => {
  publishReleases([]);
  await assert.rejects(updater().add('ogai-metal'), /no such engine/);
});

test('a file is downloaded once when several engines in a release carry it', { skip: windows }, async () => {
  const core = Buffer.from('the core every engine is built on');
  const release = ourEngine('ogai-vulkan', 'b13705-ogai2');
  for (const engine of ['llama', 'sd']) release.files.push(file(`engine/bin/${engine}/libggml.so`, core));
  publishReleases([release]);
  assert.equal((await updater().check()).phase, 'up-to-date');
  for (const engine of ['llama', 'sd'])
    assert.deepEqual(
      fs.readFileSync(engines('linux-ogai-vulkan-b13705-ogai2', 'engine', 'bin', engine, 'libggml.so')),
      core
    );
  assert.equal(fileRequests().filter(url => url === `/files/${sha(core)}`).length, 1);
});

test(
  'each machine gets one of our engines, and the CUDA one leads once its pack arrives',
  { skip: windows },
  async () => {
    publishReleases([
      ourEngine('ogai-vulkan', 'b13705-ogai2', { skipOn: 'nvidia' }),
      ourEngine('ogai-cuda', 'b13705-ogai2', { requires: 'nvidia' })
    ]);
    const chip = () => JSON.parse(fs.readFileSync(path.join(engineFolderIn(used), 'engine.json'), 'utf8')).backend;
    const pack = packBin;
    packBin = '';
    assert.deepEqual((await updater().check()).installed, { 'ogai-vulkan': 'b13705-ogai2' });
    assert.equal(chip(), 'vulkan');
    packBin = pack;
    await updater().check();
    assert.equal(chip(), 'cuda');
    fs.rmSync(engines(), { recursive: true });
    assert.deepEqual((await updater().check()).installed, { 'ogai-cuda': 'b13705-ogai2' });
  }
);

test('an index signed by another key is refused and nothing installs', async () => {
  publish('b11551', { signWith: generateKeyPairSync('ed25519').privateKey });
  const updates = updater();
  const status = await updates.check();
  assert.equal(status.phase, 'failed');
  assert.match(status.error, /signature/);
  assert.deepEqual(updates.activeRoots(), []);
  assert.deepEqual(fileRequests(), []);
});

test('a store with no index for the platform is up to date, without an error', async () => {
  const status = await updater().check();
  assert.equal(status.phase, 'up-to-date');
  assert.equal(status.error, undefined);
  assert.deepEqual(status.installed, {});
  assert.deepEqual(fileRequests(), []);
});

test('the current engine stays when the new one does not start', { skip: windows }, async () => {
  publish('b11551');
  const updates = updater();
  await updates.check();
  publish('b11600', { body: engineScript('b11600', 1) });
  const status = await updates.check();
  assert.equal(status.phase, 'failed');
  assert.match(status.error, /did not start/);
  assert.deepEqual(status.installed, { 'llama-cuda': 'b11551' });
  assert.deepEqual(updates.activeRoots(), [engines('linux-llama-cuda-b11551')]);
  assert.ok(!fs.readdirSync(engines()).some(name => name.startsWith('.staging')));
});

test(
  'the current engine stays when the new one can not answer, and that one is not fetched again',
  { skip: windows },
  async () => {
    const offer = version => {
      routes = new Map();
      publishReleases([ourEngine('ogai-vulkan', version)]);
    };
    const updates = updater({
      prove: async dir => {
        if (fs.readFileSync(path.join(dir, 'engine.json'), 'utf8').includes('b13800'))
          throw new Error('it gave an empty answer');
      }
    });
    offer('b13750-ogai1');
    assert.deepEqual((await updates.check()).installed, { 'ogai-vulkan': 'b13750-ogai1' });

    offer('b13800-ogai1');
    const status = await updates.check();
    assert.match(status.error, /did not answer: it gave an empty answer/);
    assert.deepEqual(status.installed, { 'ogai-vulkan': 'b13750-ogai1' });
    requested = [];
    assert.equal((await updates.check()).phase, 'up-to-date');
    assert.deepEqual(fileRequests(), []);

    offer('b13801-ogai1');
    assert.deepEqual((await updates.check()).installed, { 'ogai-vulkan': 'b13801-ogai1' });
  }
);

test('the previous release is kept for going back, and older ones are removed', { skip: windows }, async () => {
  const updates = updater();
  for (const version of ['b11551', 'b11600', 'b11700']) {
    publish(version);
    await updates.check();
  }
  const folders = fs.readdirSync(engines()).filter(name => name.startsWith('linux-'));
  assert.deepEqual(folders.sort(), ['linux-llama-cuda-b11600', 'linux-llama-cuda-b11700']);
  assert.deepEqual(updates.status().installed, { 'llama-cuda': 'b11700' });
});

test('what an app closed mid-install left behind is cleared', { skip: windows }, async () => {
  const left = engines('.staging-linux-llama-cuda-b11551');
  fs.mkdirSync(left, { recursive: true });
  fs.writeFileSync(path.join(left, 'half'), 'x');
  publish('b11600');
  await updater().check();
  assert.equal(fs.existsSync(left), false);
});

test('only what changed is downloaded when a new release keeps most files', { skip: windows }, async () => {
  const updates = updater();
  publish('b11551');
  await updates.check();
  fs.rmSync(path.join(packBin, 'cuda-runtime'), { recursive: true });
  requested = [];
  publish('b11600');
  await updates.check();
  assert.deepEqual(fileRequests(), [`/files/${sha(engineScript('b11600'))}`]);
  assert.equal(fs.existsSync(engines('files')), false);
});

test(
  'the store is not contacted while updates are off, and is checked when they are turned on',
  { skip: windows },
  async () => {
    enabled = false;
    publish('b11551');
    const updates = updater();
    assert.equal((await updates.check()).phase, 'disabled');
    assert.deepEqual(requested, []);
    assert.deepEqual((await updates.setEnabled(true)).installed, { 'llama-cuda': 'b11551' });
  }
);

test('an engine that failed before its first answer is left for the one before it; one that answered stays', () => {
  const release = (version, more) => ({ version, folder: `linux-ogai-vulkan-${version}`, ...more });
  const [older, newer] = [release('b1'), release('b2', { previousFolder: 'linux-ogai-vulkan-b1' })];
  for (const { folder } of [older, newer]) fs.mkdirSync(engines(folder), { recursive: true });
  writeEngineRecord(engines(), { platform: 'linux', engines: { 'ogai-vulkan': newer } });
  assert.deepEqual(leaveFailedEngine(engines(), engines(newer.folder, 'engine'), undefined), [engines(older.folder)]);
  const record = readEngineRecord(engines());
  assert.deepEqual(record.failed, { 'ogai-vulkan': 'b2' });
  assert.equal(record.engines['ogai-vulkan'].version, 'b1');
  assert.equal(leaveFailedEngine(engines(), engines(older.folder, 'engine'), undefined), null);

  writeEngineRecord(engines(), { platform: 'linux', engines: { 'ogai-vulkan': newer } });
  engineAnswered(engines(), engines(newer.folder, 'engine'));
  assert.equal(leaveFailedEngine(engines(), engines(newer.folder, 'engine'), undefined), null);
  assert.deepEqual(activeEngineRoots(engines(), readEngineRecord(engines()), undefined), [engines(newer.folder)]);
});

test('of the app’s engine folder and the store’s, the newer one runs', () => {
  const folder = (name, engine) => {
    const dir = path.join(dataDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify(engine));
    return dir;
  };
  const shipped = folder('ogai-e', { version: 'b13740-ogai2' });
  for (const [version, wins] of [
    ['b13800-ogai1', true],
    ['b13740-ogai10', true],
    ['b13740-ogai2', false],
    ['b13705-ogai11', false]
  ]) {
    const stored = folder(path.join(`linux-ogai-vulkan-${version}`, 'engine'), {});
    assert.equal(newerEngineFolder(shipped, stored), wins ? stored : shipped, version);
  }
});

test('a store llama.cpp below the one the app ships is skipped: older, or stock over our fork', () => {
  const release = (id, version) => ({ id, version, smokeTest: 'llama/llama-server', files: [] });
  const index = {
    schemaVersion: 1,
    platform: 'linux',
    engines: [
      release('llama', 'b13729'),
      release('llama-cpu', 'b13729'),
      release('llama-prism', 'prism-b12397-30256a2'),
      release('sd', 'master-1127-79dc7ca')
    ]
  };
  const ids = llama =>
    enginesToInstall(index, {}, '0.0.66', { nvidia: false }, llama ? { llama } : undefined).map(({ id }) => id);
  assert.deepEqual(ids('b13741-ogai1'), ['llama-prism', 'sd']);
  assert.deepEqual(ids('b13700'), ['llama', 'llama-cpu', 'llama-prism', 'sd']);
  assert.deepEqual(ids(), ['llama', 'llama-cpu', 'llama-prism', 'sd']);
});

test('a downgrade is an older build, or a stock one over our fork; each engine is held to its own pin', () => {
  const pins = { llama: 'b13741-ogai1', openvino: 'b13718', sd: 'master-1350-f8259ea', whisper: 'v1.9.5' };
  for (const [id, version, older] of [
    ['llama-cuda', 'b13729', true],
    ['llama-cuda', 'b13741', true],
    ['llama', 'b13743', true],
    ['llama', 'b13750-ogai1', false],
    ['llama', 'b13741-ogai2', false],
    ['llama-prism', 'prism-b12397-30256a2', false],
    ['sd', 'master-1127-79dc7ca', true],
    ['sd-cuda', 'master-1127-79dc7ca', true],
    ['sd', 'master-1351-0a1b2c3', false],
    ['whisper-cpu', 'v1.9.4', true],
    ['whisper', 'v1.9.5', false],
    ['whisper', 'v1.10.0', false],
    // The Intel NPU engine is a stock build, whatever the fork's number.
    ['llama-openvino', 'b13730', false],
    ['llama-openvino', 'b13700', true]
  ])
    assert.equal(downgradesShippedEngine({ id, version }, pins), older, `${id} ${version}`);
  assert.equal(downgradesShippedEngine({ id: 'llama', version: 'b13750' }, { llama: 'b13741' }), false);
  assert.equal(downgradesShippedEngine({ id: 'whisper', version: 'b1' }, { llama: 'b13741-ogai1' }), false);
});

test('the very build the app came with is not downloaded again', () => {
  const wanted = (version, nvidia = false, installed = {}) => {
    const release = id => ({ id, version, smokeTest: 'whisper/whisper-server', files: [] });
    const index = { schemaVersion: 1, platform: 'linux', engines: [release('whisper'), release('whisper-cuda')] };
    const pins = { llama: 'b13747-ogai1', whisper: 'v1.9.5' };
    return enginesToInstall(index, installed, '0.0.66', { nvidia }, pins).map(({ id }) => id);
  };
  assert.deepEqual(wanted('v1.9.5'), []);
  assert.deepEqual(wanted('v1.9.6'), ['whisper']);
  // The store takes back a build that turned out bad: the app's own replaces it.
  assert.deepEqual(wanted('v1.9.5', false, { whisper: 'v1.9.6' }), ['whisper']);
  assert.deepEqual(wanted('v1.9.5', false, { whisper: 'v1.9.5' }), []);
  // The app comes without the NVIDIA build, so that one is still worth its download.
  assert.deepEqual(wanted('v1.9.5', true), ['whisper-cuda']);
});

/** A Windows engine from the store that came without the Microsoft Visual C++ runtime gets the one the app ships, so
 *  Windows does not stop it at once (0xC0000135). */
const RUNTIME_DLLS = ['MSVCP140.dll', 'MSVCP140_1.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'VCOMP140.dll'];

function windowsEngine() {
  const runtime = path.join(dataDir, 'app-bin', 'llama');
  const staging = engines('.staging-win32-llama-cuda-b13718');
  const put = (at, body = 'x') => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, body);
  };
  for (const name of RUNTIME_DLLS) put(path.join(runtime, name), `runtime ${name}`);
  // Not part of the runtime: must stay behind.
  put(path.join(runtime, 'llama.dll'));
  put(path.join(runtime, 'llama-server.exe'));
  const files = names => {
    for (const name of names) put(path.join(staging, ...name.split('/')), 'engine');
    return names.map(name => ({ path: name }));
  };
  return { runtime, files, staging, names: folder => fs.readdirSync(path.join(staging, folder)).sort() };
}

test('each folder with a program and no Visual C++ runtime gets the one the app ships', () => {
  const { runtime, files, staging, names } = windowsEngine();
  const engine = files([
    'llama-cuda/llama-server.exe',
    'llama-cuda/ggml-cuda.dll',
    'cuda-runtime/cudart64_12.dll',
    'tools/sd-cli.exe',
    'tools/VCRUNTIME140.dll'
  ]);
  assert.deepEqual(supplyVcRuntime(staging, engine, runtime), ['llama-cuda']);
  assert.deepEqual(names('llama-cuda'), ['ggml-cuda.dll', 'llama-server.exe', ...RUNTIME_DLLS].sort());
  const copied = path.join(staging, 'llama-cuda', 'VCRUNTIME140.dll');
  assert.equal(fs.readFileSync(copied, 'utf8'), 'runtime VCRUNTIME140.dll');
  // A folder with no program, and one that brought its own runtime, are left as published.
  assert.deepEqual(names('cuda-runtime'), ['cudart64_12.dll']);
  assert.deepEqual(names('tools'), ['VCRUNTIME140.dll', 'sd-cli.exe']);
  assert.equal(fs.readFileSync(path.join(staging, 'tools', 'VCRUNTIME140.dll'), 'utf8'), 'engine');
});

test('nothing changes when the app has no Visual C++ runtime to give', () => {
  const { files, staging, names } = windowsEngine();
  const engine = files(['llama-cuda/llama-server.exe']);
  assert.deepEqual(supplyVcRuntime(staging, engine, null), []);
  assert.deepEqual(supplyVcRuntime(staging, engine, path.join(dataDir, 'missing')), []);
  assert.deepEqual(names('llama-cuda'), ['llama-server.exe']);
});
