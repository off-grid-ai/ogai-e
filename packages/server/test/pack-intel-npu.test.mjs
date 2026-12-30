// Chat on the Intel NPU needs a Windows pack that has it. One without it looks fine: chat goes to another chip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest } from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const checker = path.join(here, '..', 'engines', 'check-intel-npu.mjs');
const PROGRAM = 'bin/llama-openvino/llama-server.exe';
const GOOD = { 'lemond.exe': 'MZ cuda vulkan intel-npu cpu', [PROGRAM]: 'MZ' };

function check(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-intel-npu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const { status, stderr } = spawnSync(process.execPath, [checker, dir], { encoding: 'utf8' });
  return { status, said: stderr.trim() };
}

test('a Windows pack with the NPU program and an engine service that knows it is accepted', t =>
  assert.deepEqual(check(t, GOOD), { status: 0, said: '' }));

test('a pack without the NPU program is refused', t =>
  assert.deepEqual(check(t, { 'lemond.exe': GOOD['lemond.exe'] }), {
    status: 1,
    said: `NO INTEL NPU: ${PROGRAM} is missing`
  }));

test('a pack whose engine service is too old for the NPU is refused', t =>
  assert.deepEqual(check(t, { ...GOOD, 'lemond.exe': 'MZ cuda vulkan cpu' }), {
    status: 1,
    said: 'NO INTEL NPU: this lemond.exe does not know the intel-npu chip'
  }));

// repack.sh writes intelNpu into a pack's entry once the pack passed the check above.
test('every x64 Windows pack this version downloads runs chat on the Intel NPU', () => {
  const { packs } = readManifest(path.join(here, '..', 'packs.json'));
  const without = Object.entries(packs)
    .filter(([key, pack]) => key.startsWith('win32-x64-') && pack.intelNpu !== true)
    .map(([key, pack]) => `${key} ${pack.version}`);
  assert.deepEqual(without, [], 'pin a pack that repack.sh made with the Intel NPU');
});
