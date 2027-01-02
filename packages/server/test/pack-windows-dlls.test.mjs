// LiteRT looks for the DirectX compiler only beside itself. Without it, no Windows computer runs it on its graphics card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engines', 'check-windows-dlls.mjs');

function check(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-windows-dlls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), 'MZ');
  }
  return spawnSync(process.execPath, [checker, dir], { encoding: 'utf8' });
}

const COMPILER = ['dxcompiler.dll', 'dxil.dll'];

test('a Windows pack with the DirectX compiler beside LiteRT is accepted', t =>
  assert.equal(
    check(
      t,
      ['litert-server.exe', ...COMPILER].map(name => `bin/litert-server/${name}`)
    ).status,
    0
  ));

test('a Windows pack that has it only beside another program is refused', t => {
  const files = ['bin/litert-server/litert-server.exe', ...COMPILER.map(name => `bin/ort-server/${name}`)];
  const { status, stderr } = check(t, files);
  assert.equal(status, 1);
  assert.match(stderr, /litert-server\.exe needs dxcompiler\.dll, dxil\.dll/);
});
