// Tools and an answer's format reach llama.cpp in the order the caller wrote them, through the real SDK and server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const FIELD = 'ogai_sent_order';
const ROUTE = '/api/v1/chat/completions';
const messages = [{ role: 'user', content: 'What is the capital of France?' }];
const schema = {
  type: 'object',
  properties: { y: { type: 'integer' }, x: { type: 'object', properties: { b: {}, a: {} } } },
  required: ['y', 'x']
};
const tools = [{ type: 'function', function: { name: 'point', description: 'Point at it', parameters: schema } }];
const response_format = { type: 'json_schema', json_schema: { name: 'place', schema } };

async function withChats(use) {
  const engines = fakeEngines({ chats: { 'chat.gguf': {}, mlx: {} } });
  engines.install('mlx', 'metal');
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('chat', { recipe: 'llamacpp', checkpoint: '/models/chat.gguf' });
    await ai.pull('other', { recipe: 'mlx', checkpoint: '/models/mlx' });
    /** What the engine service got for one chat. */
    const sent = async (body, { model = 'chat', route = '/v1/chat/completions' } = {}) => {
      const run = { type: 'chat', model, stream: body.stream, input: { ...body, messages } };
      const reply = await fetch(server.url + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(route === '/v1/run' ? run : { model, messages, ...body })
      });
      await reply.arrayBuffer();
      const got = engines.calls(ROUTE).at(-1);
      assert.equal(got.model, model);
      return got;
    };
    await use(sent);
  } finally {
    await server.stop();
  }
}

for (const route of ['/v1/chat/completions', '/v1/run'])
  for (const stream of [false, true])
    test(`${stream ? 'a streamed' : 'a plain'} chat on ${route} carries its tools and format in the order sent`, () =>
      withChats(async sent => {
        for (const asked of [{ tools, response_format }, { tools }, { response_format }]) {
          const got = await sent({ ...asked, stream }, { route });
          assert.equal(got[FIELD], JSON.stringify(asked));
          assert.deepEqual([got.tools, got.response_format], [asked.tools, asked.response_format]);
          assert.deepEqual(got.messages, messages);
        }
      }));

test('a chat with neither, or for another engine, carries nothing more', () =>
  withChats(async sent => {
    assert.ok(!(FIELD in (await sent({}))));
    assert.ok(!(FIELD in (await sent({ tools: null }))));
    assert.ok(!(FIELD in (await sent({ tools }, { model: 'other' }))));
  }));

test('the field is written by this server only: one from a caller is dropped', () =>
  withChats(async sent => {
    for (const route of ['/v1/chat/completions', '/v1/run']) {
      assert.ok(!(FIELD in (await sent({ [FIELD]: '{"tools":[]}' }, { route }))));
      assert.equal((await sent({ tools, [FIELD]: '{"tools":[]}' }, { route }))[FIELD], JSON.stringify({ tools }));
      assert.ok(!(FIELD in (await sent({ tools, [FIELD]: 'x' }, { route, model: 'other' }))));
    }
  }));
