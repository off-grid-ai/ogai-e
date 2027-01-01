// New engines answer once before an app moves to them. The server is real; the engine service is the fake one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { proveEngine } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

/** An engine folder with a search model in it. */
function folder(t, options) {
  const { dir } = fakeEngines(options);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'engine.json');
  const engine = JSON.parse(fs.readFileSync(file, 'utf8'));
  const models = [{ id: 'search', kind: 'embedding', files: ['search.gguf'] }];
  fs.writeFileSync(file, JSON.stringify({ ...engine, models }));
  return dir;
}

const skip = process.platform === 'win32';

test('engines that answer as well as those in use are good', { skip }, async t => {
  await proveEngine(folder(t, {}), folder(t, {}));
  await proveEngine(folder(t, { chips: ['cpu'] }), null);
});

test('engines that only run on the processor, where those in use reach the card, are not', { skip }, async t => {
  await assert.rejects(
    proveEngine(folder(t, { chips: ['cpu'] }), folder(t, { chips: ['vulkan', 'cpu'] })),
    /ran on the processor, where the engine in use runs on vulkan/
  );
});
