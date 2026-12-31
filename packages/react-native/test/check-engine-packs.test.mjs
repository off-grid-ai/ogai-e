// A release goes out only when an arm64 pack is published and every pack was built for the release's React Native,
// llama.rn bridge and llama.cpp build (or a newer one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packProblems } from '../scripts/check-engine-packs.mjs';

const release = { engineVersion: '0.13.0-b13705.8', reactNative: '0.83.1', bridge: 'new', llamaBuild: 13705 };
const pack = { ...release, abi: 'arm64-v8a' };

test('packs built for this release pass, and so does a newer llama.cpp', () => {
  assert.deepEqual(packProblems([pack, { ...pack, abi: 'x86_64' }], release), []);
  assert.deepEqual(packProblems([{ ...pack, llamaBuild: 13800 }], release), []);
});

for (const [what, packs, says] of [
  ['no arm64 pack', [{ ...pack, abi: 'x86_64' }], /no arm64-v8a pack/],
  ['another React Native', [{ ...pack, reactNative: '0.82.0' }], /React Native 0\.82\.0/],
  ['another bridge', [{ ...pack, bridge: 'old' }], /another llama\.rn bridge/],
  ['an older llama.cpp', [{ ...pack, llamaBuild: 12032 }], /b12032/]
])
  test(`a release with ${what} is stopped`, () => {
    const problems = packProblems(packs, release);
    assert.equal(problems.length, 1);
    assert.match(problems[0], says);
  });

test('it checks when an app runs it through the link in its node_modules', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'packs-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(fileURLToPath(new URL('..', import.meta.url)), path.join(dir, 'react-native'));
  const script = path.join(dir, 'react-native/scripts/check-engine-packs.mjs');
  const { status, stderr } = spawnSync(process.execPath, [script, '--react-native', 'none'], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stderr, /say which React Native/);
});
