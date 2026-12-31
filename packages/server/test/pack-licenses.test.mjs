// A pack never goes out with a program, a library or a model that lacks its licence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engines = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engines');
const checker = path.join(engines, 'check-licenses.mjs');

function pack(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-licenses-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const check = dir => spawnSync(process.execPath, [checker, dir], { encoding: 'utf8' });
const GOOD = {
  lemond: 'x',
  'licenses/lemonade.txt': 'Apache',
  'licenses/llama.cpp.txt': 'MIT',
  'licenses/espeak-ng.txt': 'GPL',
  'licenses/models.txt': 'https://huggingface.co/hexgrad/Kokoro-82M  (licence: apache-2.0)',
  'models/kokoro-82m-f16.gguf': 'x',
  'models/mmproj-kokoro-82m-f16.gguf': 'x',
  'bin/llama-cpu/llama-server': 'x',
  'bin/core-cuda/libggml.so': 'x',
  'bin/espeak-ng/espeak-ng': 'x',
  'bin/sherpa-onnx/LICENSE': 'Apache',
  'bin/ort-server/licenses/ort-server.txt': 'MIT',
  'bin/ort-server/ocr/det.onnx': 'x',
  'bin/ort-server/ocr/LICENSE': 'Apache'
};

test('a pack with a licence for everything in it is accepted', t => {
  const { status, stderr } = check(pack(t, GOOD));
  assert.equal(stderr, '');
  assert.equal(status, 0);
});

for (const [what, change, named] of [
  ['eSpeak NG without the GPL', { 'licenses/espeak-ng.txt': '' }, 'bin/espeak-ng'],
  ['a new program without a licence', { 'bin/new-engine/run': 'x' }, 'bin/new-engine'],
  ['an empty licence file', { 'bin/sherpa-onnx/LICENSE': '' }, 'bin/sherpa-onnx'],
  ['a model inside a licensed program', { 'bin/ort-server/ocr/LICENSE': '' }, 'bin/ort-server/ocr'],
  ['a model nobody named', { 'models/new-model-q8_0.gguf': 'x' }, 'models/new-model-q8_0.gguf'],
  ['no licence for lemond', { 'licenses/lemonade.txt': '' }, 'lemond']
])
  test(`a pack is refused for ${what}`, t => {
    const { status, stderr } = check(pack(t, { ...GOOD, ...change }));
    assert.equal(status, 1);
    assert.equal(stderr.trim(), `NO LICENCE for ${named}`);
  });

test(
  'eSpeak NG states its version and source, and a changed source stops the build',
  { skip: process.platform === 'win32' },
  t => {
    const source = pack(t, {
      'CMakeLists.txt': 'project(espeak-ng\n  VERSION 1.52.0\n)\n',
      COPYING: 'GNU GENERAL PUBLIC LICENSE',
      'COPYING.APACHE': 'a',
      'COPYING.BSD2': 'b',
      'COPYING.UCD': 'c'
    });
    const git = (...args) =>
      execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        encoding: 'utf8'
      }).trim();
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'source');
    const licence = () => spawnSync('bash', [path.join(engines, 'espeak-license.sh'), source], { encoding: 'utf8' });
    const said = licence();
    assert.equal(said.status, 0, said.stderr);
    assert.match(said.stdout, /^eSpeak NG 1\.52\.0,/);
    assert.ok(said.stdout.includes(`/tree/${git('rev-parse', 'HEAD')}`));
    assert.match(said.stdout, /GNU GENERAL PUBLIC LICENSE/);
    fs.appendFileSync(path.join(source, 'CMakeLists.txt'), '# ours\n');
    assert.equal(licence().status, 1);
  }
);
