import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { askLemonade } from '@ogai/router/lemonade';
import { localHost, patientFetch } from '../dist/index.js';

const serving = async (answer, use) => {
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    answer(req, Buffer.concat(parts), res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await use(localHost(`http://127.0.0.1:${server.address().port}`, 'secret'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

test('a call reaches the engine host on every Node this package supports', () =>
  serving(
    (req, body, res) => res.end(JSON.stringify({ key: req.headers.authorization, got: JSON.parse(body) })),
    async host => {
      const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"mine"}' };
      const reply = await askLemonade(host, '/api/v1/load', init);
      assert.deepEqual(await reply.json(), { key: 'Bearer secret', got: { model: 'mine' } });
    }
  ));

test('a recording sent as a form arrives as a form, with its file', () =>
  serving(
    (req, body, res) => res.end(`${req.headers['content-type']}\n${body.toString('latin1')}`),
    async host => {
      const form = new FormData();
      form.set('model', 'whisper');
      form.set('file', new Blob(['sound']), 'note.wav');
      const text = await (
        await askLemonade(host, '/api/v1/audio/transcriptions', { method: 'POST', body: form })
      ).text();
      assert.match(text, /^multipart\/form-data; boundary=/);
      assert.match(text, /name="model"\r\n\r\nwhisper/);
      assert.match(text, /filename="note.wav"[\s\S]*sound/);
    }
  ));

test('a call that is cancelled stops', () =>
  serving(
    () => {},
    async host => {
      const stop = new AbortController();
      const asked = askLemonade(host, '/api/v1/chat/completions', { method: 'POST', body: '{}', signal: stop.signal });
      setTimeout(() => stop.abort(), 50);
      await assert.rejects(asked, { name: 'AbortError' });
    }
  ));

test('it takes what fetch takes: an address, a URL or a whole request', () =>
  serving(
    (req, body, res) =>
      req.url === '/moved'
        ? res.writeHead(302, { location: '/' }).end()
        : res.end(JSON.stringify({ method: req.method, type: req.headers['content-type'], body: body.toString() })),
    async ({ url }) => {
      const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' };
      const heard = { method: 'POST', type: 'application/json', body: '{"a":1}' };
      for (const asked of [[url, init], [new URL(url), init], [new Request(url, init)]])
        assert.deepEqual(await (await patientFetch(...asked)).json(), heard);
      assert.equal((await patientFetch(`${url}/moved`, { redirect: 'manual' })).status, 302);
      const cancelled = new Request(url, { signal: AbortSignal.abort() });
      await assert.rejects(patientFetch(cancelled), { name: 'AbortError' });
    }
  ));
