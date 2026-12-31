// An engine program is started once before an app relies on it, with the libraries that come beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startsOnce } from '../dist/index.js';

const windows = process.platform === 'win32';

function program(t, script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-starts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'llama-cuda', 'llama-server');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { root, file };
}

test('a program that says its version starts', { skip: windows }, async t => {
  const { file } = program(t, '[ "$1" = --version ]');
  await startsOnce(file);
});

test('it finds the NVIDIA libraries in the folder beside it', { skip: process.platform !== 'linux' }, async t => {
  const { root, file } = program(t, 'echo "$LD_LIBRARY_PATH" > "$(dirname "$0")/looked-in"');
  await startsOnce(file);
  const looked = fs
    .readFileSync(path.join(root, 'llama-cuda', 'looked-in'), 'utf8')
    .trim()
    .split(':');
  assert.ok(looked.includes(path.join(root, 'llama-cuda')));
  assert.ok(looked.includes(path.join(root, 'cuda-runtime')));
});

test('one that ends with an error does not, and says how it ended', { skip: windows }, async t => {
  await assert.rejects(startsOnce(program(t, 'exit 7').file), { code: 7 });
});

test('one that hangs is stopped', { skip: windows }, async t => {
  await assert.rejects(startsOnce(program(t, 'exec tail -f /dev/null').file, 200), { killed: true });
});

test('a missing program is an error', async () => {
  await assert.rejects(startsOnce(path.join(os.tmpdir(), 'no-such-engine')), { code: 'ENOENT' });
});
