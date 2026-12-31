// ogai-e as the one file people download (scripts/build-binary.mjs), alone in a folder: it starts, and has the files the
// npm package carries beside its code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fakeEngines } from './fake-engines.mjs';

const PACKAGE = path.resolve(import.meta.dirname, '..');

test('the one-file program starts alone in a folder, with its small models inside', async () => {
  const built = execFileSync(process.execPath, [path.join(PACKAGE, 'scripts', 'build-binary.mjs')], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const engines = fakeEngines();
  // An engine for the small models, so they are offered.
  const onnx = path.join(engines.dir, 'bin', 'ort-server');
  fs.mkdirSync(onnx, { recursive: true });
  fs.writeFileSync(path.join(onnx, process.platform === 'win32' ? 'ort-server.exe' : 'ort-server'), '');
  const program = path.join(engines.dir, 'ogai-e');
  fs.copyFileSync(built.trim().split('\n').at(-1), program);
  const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'));
  assert.equal(execFileSync(program, ['--version'], { encoding: 'utf8' }).trim(), version);

  const args = ['--engine-dir', engines.dir, '--home', engines.home, '--port', '0', '--vllm', 'off'];
  const server = spawn(program, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    for await (const line of createInterface({ input: server.stderr })) if (/http:\/\//.test(line)) break;
    const model = path.join('models', 'openwakeword', 'embedding_model.onnx');
    assert.deepEqual(
      fs.readFileSync(path.join(engines.home, 'lemonade', 'shipped', model)),
      fs.readFileSync(path.join(PACKAGE, model))
    );
  } finally {
    server.kill();
  }
});
