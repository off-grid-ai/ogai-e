// Picking a label through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

async function withPicker(use) {
  const engines = fakeEngines();
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('picker', { recipe: 'llamacpp', checkpoint: '/models/picker.gguf' });
    await use(ai, engines);
  } finally {
    await server.stop();
  }
}

test('the model picks one of the labels, and scores each', () =>
  withPicker(async (ai, engines) => {
    const { items, ran_on } = await ai.label('What next?', ['Sign in', 'Print'], {
      model: 'picker',
      text: 'A login page'
    });
    assert.deepEqual(
      items.map(({ label, index, score }) => [label, index, Math.round(score * 100)]),
      [
        ['Print', 1, 75],
        ['Sign in', 0, 25]
      ]
    );
    assert.equal(ran_on.device, 'vulkan');
    const [asked] = engines.calls('/api/v1/completions');
    assert.equal(
      asked.prompt,
      'Context:\nA login page\nQuestion: What next?\nOptions:\n(A) Sign in\n(B) Print\nAnswer: ('
    );
    assert.equal(asked.grammar, 'root ::= [AB]');
  }));

test('a request it can not answer says what to change', () =>
  withPicker(async ai => {
    const ask = input => ai.run({ type: 'label', model: 'picker', input });
    const eleven = Array.from({ length: 11 }, (_, i) => `${i}`);
    await assert.rejects(ask({ labels: ['a', 'b'] }), /"question"/);
    await assert.rejects(ask({ question: 'Which?' }), /"labels"/);
    await assert.rejects(ask({ question: 'Which?', labels: ['a'] }), /2 to 10/);
    await assert.rejects(ask({ question: 'Which?', labels: eleven }), /2 to 10/);
    await assert.rejects(ask({ question: 'Which?', labels: ['a', 'b'], image: 'aGk=' }), /picks from text/);
    await assert.rejects(ask({ question: 'unsure', labels: ['a', 'b'] }), /did not pick/);
  }));
