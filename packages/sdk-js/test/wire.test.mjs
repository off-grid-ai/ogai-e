// The wire, without a server: real SSE bytes and real error bodies through the SDK's own reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ChatStream,
  errorFrom,
  ModelNotInstalledError,
  EnginePinNotMetError,
  AuthenticationError,
  Ogai,
  OgaiError
} from '../dist/index.js';

const RAN = {
  runtime: 'llama.cpp',
  device: 'cuda',
  planned: { runtime: 'llama.cpp', device: 'cuda' },
  fallback_from: []
};

function body(text, cut = 7) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += cut) c.enqueue(bytes.subarray(i, i + cut));
      c.close();
    }
  });
}

test("a stream split at odd places still reads whole, and the last frame's ran_on wins", async () => {
  const frames = [
    {
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Hel' }, finish_reason: null }]
    },
    { object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'lo é' }, finish_reason: 'stop' }] },
    { object: 'chat.completion.chunk', choices: [], ran_on: RAN }
  ];
  const sse = frames.map(f => `data: ${JSON.stringify(f)}\r\n\r\n`).join('') + 'data: [DONE]\n\n';
  const stream = new ChatStream(body(sse), undefined);
  const words = [];
  for await (const w of stream.textStream()) words.push(w);
  assert.deepEqual(words, ['Hel', 'lo é']);
  assert.equal(stream.text, 'Hello é');
  assert.deepEqual(stream.ranOn, RAN);
});

test('an error frame mid-stream throws', async () => {
  const sse = `data: ${JSON.stringify({ error: { message: 'engine died', type: 'model_load_error' } })}\n\n`;
  await assert.rejects(new ChatStream(body(sse), undefined).final(), /engine died/);
});

test('each documented error becomes its own class', () => {
  const nm = errorFrom(409, {
    error: { message: 'no image model', code: 'model_not_installed', suggested_model: 'sd-turbo' }
  });
  assert.ok(nm instanceof ModelNotInstalledError);
  assert.equal(nm.suggestedModel, 'sd-turbo');
  assert.ok(
    errorFrom(409, { error: { message: 'pinned', type: 'engine_pin_not_met' } }) instanceof EnginePinNotMetError
  );
  assert.ok(errorFrom(401, { error: { message: 'key', type: 'authentication_error' } }) instanceof AuthenticationError);
  const nf = errorFrom(404, { error: { message: 'File Not Found', type: 'not_found_error', code: 404 } });
  assert.equal(nf.code, 'not_found_error');
  assert.ok(nf instanceof OgaiError);
});

test('a wait Node itself cut short says so, and is not asked of another address', async () => {
  const asked = [];
  const late = Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
  const client = new Ogai({
    fetch: async url => {
      asked.push(new URL(url).port);
      throw late;
    }
  });
  await assert.rejects(client.label('Which?', ['a', 'b']), error => /^No answer from .* in time/.test(error.message));
  assert.equal(asked.length, 1);
});
