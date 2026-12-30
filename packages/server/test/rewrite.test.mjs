// A model that writes a text again, through the real SDK and the real server; only the engine programs are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

async function withRewriter(options, use) {
  const engines = fakeEngines(options);
  const program = path.join(engines.dir, 'bin', 'ort-server', 'ort-server');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, '', { mode: 0o755 });
  fs.writeFileSync(path.join(path.dirname(program), 'chips.json'), JSON.stringify(['cuda', 'cpu']));
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('grammar', {
      recipe: 'onnxruntime',
      labels: ['rewrite'],
      checkpoint: '/models/grammar/encoder_model.onnx'
    });
    await use(ai);
  } finally {
    await server.stop();
  }
}

test('the last message comes back written again, on the processor', () =>
  withRewriter({ chips: ['cuda', 'cpu'] }, async ai => {
    const { text, ran_on } = await ai.chat('Here is a mistake.', { model: 'grammar' });
    assert.equal(text, 'Here is no mistake.');
    assert.equal(ran_on.runtime, 'onnxruntime');
    assert.equal(ran_on.device, 'cpu');
  }));

test('a chat that names no model never goes to it', () =>
  withRewriter({}, async ai => {
    await assert.rejects(ai.chat('Hello'), /no chat model yet/);
  }));

test('what it cannot write is refused with the reason', () =>
  withRewriter({}, async ai => {
    const named = { model: 'grammar' };
    await assert.rejects(ai.chat(' ', named), /send it as the last message/);
    await assert.rejects(ai.chat('long '.repeat(50), named), /128 tokens/);
    await assert.rejects(ai.chat('Hello', { ...named, device: 'cuda' }), /only runs on the processor/);
    await assert.rejects(ai.stream('Hello', named), /leave out "stream"/);
  }));
