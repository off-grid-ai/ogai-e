import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ogai = join(here, '..', 'cli.js');
const serverPkgPath = require.resolve('ogai-e/package.json');
const serverPkg = JSON.parse(readFileSync(serverPkgPath, 'utf8'));
const ogaiE = join(dirname(serverPkgPath), serverPkg.bin['ogai-e']);
const run = (bin, ...args) => execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

test('ogai --help prints what ogai-e --help prints', () => {
  const want = run(ogaiE, '--help');
  assert.match(want, /^ogai-e:/);
  assert.equal(run(ogai, '--help'), want);
});

test('ogai -e --help prints what ogai-e --help prints', () => {
  assert.equal(run(ogai, '-e', '--help'), run(ogaiE, '--help'));
});

test('ogai pins the ogai-e it ships with, at the same version', () => {
  const own = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
  assert.equal(own.dependencies['ogai-e'], serverPkg.version);
  assert.equal(own.version, serverPkg.version);
});
