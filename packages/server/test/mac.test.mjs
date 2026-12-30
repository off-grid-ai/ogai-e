import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  chatSlotsFor,
  ensureMlxEnv,
  lemonadeInfo,
  LemonadeProcess,
  mlxPins,
  mlxReady,
  mlxStore,
  readEngineFolder,
  startsOnThisSystem
} from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';
import { CHECK_REPORTS } from './reports-off.mjs';

const GB = 2 ** 30;

test('a Mac keeps one chat slot per 12 GB of shared memory; cards with their own memory keep 8', () => {
  assert.equal(chatSlotsFor('darwin', 24 * GB), 2);
  assert.equal(chatSlotsFor('darwin', 16 * GB), 1);
  assert.equal(chatSlotsFor('darwin', 8 * GB), 1);
  assert.equal(chatSlotsFor('darwin', 64 * GB), 5);
  assert.equal(chatSlotsFor('darwin', 128 * GB), 8);
  assert.equal(chatSlotsFor('linux', 16 * GB), 8);
  assert.equal(chatSlotsFor('win32', 16 * GB), 8);
});

function macPack() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-mac-'));
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ backend: 'metal', models: [] }));
  fs.mkdirSync(path.join(dir, 'resources'));
  fs.writeFileSync(
    path.join(dir, 'resources', 'uv.json'),
    JSON.stringify({
      uv_macos_arm64: { version: '0.11.32', url: 'https://example.invalid/uv.tar.gz', sha256: 'a'.repeat(64), size: 1 }
    })
  );
  fs.writeFileSync(
    path.join(dir, 'resources', 'backend_versions.json'),
    JSON.stringify({ mlx: { metal: 'mlx-lm-0.32.2' } })
  );
  return readEngineFolder(dir);
}

test('an engine is offered only on a macOS it can start on', () => {
  const offered = (recipe, darwin) => startsOnThisSystem(recipe, 'darwin', darwin);
  assert.deepEqual(
    ['22.6.0', '23.0.0'].map(release => offered('onnxruntime', release)),
    [false, true]
  );
  for (const recipe of ['mlx', 'executorch', 'anemll'])
    assert.deepEqual(
      ['23.6.0', '24.0.0'].map(release => offered(recipe, release)),
      [false, true]
    );
  assert.ok(offered('litert', '21.0.0'));
  assert.ok(startsOnThisSystem('executorch', 'linux', '6.8.0'));
});

test('the MLX pins come from the pack; a pack without them has no MLX route', () => {
  assert.deepEqual(mlxPins(macPack())?.pin, 'mlx-lm-0.32.2');
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-cuda-'));
  fs.writeFileSync(path.join(bare, 'engine.json'), JSON.stringify({ backend: 'cuda', models: [] }));
  assert.equal(mlxPins(readEngineFolder(bare)), undefined);
});

test("MLX counts as ready only when Lemonade's own records match the pin and Python is there", () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-cache-'));
  const store = mlxStore(cache);
  const env = path.join(store, 'envs', 'mlx-lm-0.32.2');
  assert.equal(mlxReady(cache, 'mlx-lm-0.32.2'), false);
  // As Lemonade lays an environment out: its Python is in `venv`.
  fs.mkdirSync(path.join(env, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(env, 'venv', 'bin', 'python'), '');
  fs.writeFileSync(path.join(env, 'lemonade-ready.json'), JSON.stringify({ id: 'mlx-lm-0.32.2' }));
  fs.writeFileSync(path.join(store, 'active.json'), JSON.stringify({ id: 'mlx-lm-0.32.2', env: 'mlx-lm-0.32.2' }));
  assert.equal(mlxReady(cache, 'mlx-lm-0.32.2'), true);
  assert.equal(mlxReady(cache, 'mlx-lm-0.33.0'), false);
  // One with its Python outside `venv` is no use to Lemonade, so it is built again.
  fs.renameSync(path.join(env, 'venv', 'bin'), path.join(env, 'bin'));
  assert.equal(mlxReady(cache, 'mlx-lm-0.32.2'), false);
});

test('MLX is set up with every usage report off', { skip: process.platform === 'win32' }, async t => {
  const real = ['platform', 'arch'].map(name => [name, Object.getOwnPropertyDescriptor(process, name)]);
  t.after(() => real.forEach(([name, was]) => Object.defineProperty(process, name, was)));
  const pack = macPack();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-mlx-'));
  const uv = path.join(cache, 'bin', 'uv', mlxPins(pack).uv.version, 'uv');
  fs.mkdirSync(path.dirname(uv), { recursive: true });
  // Stands in for uv and for the Python it installs: `uv venv ... <folder>` puts a copy of itself there.
  fs.writeFileSync(
    uv,
    `#!/usr/bin/env node
${CHECK_REPORTS}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'venv') {
  fs.mkdirSync(args.at(-1) + '/bin', { recursive: true });
  fs.copyFileSync(__filename, args.at(-1) + '/bin/python');
}
`,
    { mode: 0o755 }
  );
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  Object.defineProperty(process, 'arch', { value: 'arm64', configurable: true });
  t.mock.method(os, 'release', () => '23.6.0');
  await assert.rejects(ensureMlxEnv(pack, cache), /macOS 15/);
  os.release.mock.mockImplementation(() => '24.0.0');
  const heard = [];
  await ensureMlxEnv(pack, cache, undefined, percent => heard.push(percent));
  assert.deepEqual(heard, [5, 15, 90, 100]);
  assert.ok(mlxReady(cache, 'mlx-lm-0.32.2'));
});

test(
  'an engine installed while Lemonade runs is seen without a restart',
  { skip: process.platform === 'win32' },
  async t => {
    const fake = fakeEngines();
    const lemonade = new LemonadeProcess(readEngineFolder(fake.dir), { workDir: fake.home });
    const host = await lemonade.start();
    t.after(() => lemonade.stop());
    fake.install('mlx', 'metal');
    assert.equal((await lemonadeInfo(host)).recipes.mlx, undefined);
    await lemonade.rescan('mlx', 'metal');
    assert.equal((await lemonadeInfo(host)).recipes.mlx.backends.metal.state, 'installed');
  }
);
