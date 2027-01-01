// The time limit is on silence, against a real HTTP server: long work that keeps talking is never cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ConnectionError, ModelLoadError, Ogai } from '../dist/index.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function against(handler, use) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await use(baseURL => new Ogai({ baseURL, timeoutMs: 200 }), `http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
const word = content => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
const events = res => res.writeHead(200, { 'content-type': 'text/event-stream' });

test('a reply that keeps coming outlives the limit many times over', () =>
  against(
    async (_req, res) => {
      events(res);
      for (let i = 0; i < 10; i++) {
        res.write(word(`${i} `));
        await wait(60);
      }
      res.end('data: [DONE]\n\n');
    },
    async (client, url) => {
      const { text } = await (await client(url).stream('count')).final();
      assert.equal(text, '0 1 2 3 4 5 6 7 8 9 ');
    }
  ));

test('a reply that goes quiet halfway ends with a clear error, and keeps what came', () =>
  against(
    (_req, res) => {
      events(res);
      res.write(word('Hello'));
    },
    async (client, url) => {
      const stream = await client(url).stream('hi');
      await assert.rejects(stream.final(), error => error instanceof ConnectionError && /in time/.test(error.message));
      assert.equal(stream.text, 'Hello');
    }
  ));

test('time your own code takes between two pieces does not count', () =>
  against(
    (_req, res) => {
      events(res);
      res.end(`${word('a')}${word('b')}data: [DONE]\n\n`);
    },
    async (client, url) => {
      let text = '';
      for await (const words of (await client(url).stream('hi')).textStream()) {
        text += words;
        await wait(300);
      }
      assert.equal(text, 'ab');
    }
  ));

test('a server that never answers is given up on, and 0 waits for it', () =>
  against(
    async (_req, res) => {
      await wait(400);
      res.end('{"data":[]}');
    },
    async (client, url) => {
      await assert.rejects(client(url).models(), ConnectionError);
      assert.deepEqual(await client(url).models({ timeoutMs: 0 }), []);
    }
  ));

test('stopping a reply yourself is not an error of the server', () =>
  against(
    (_req, res) => {
      events(res);
      res.write(word('Hello'));
    },
    async (client, url) => {
      const stop = new AbortController();
      const stream = await client(url).stream('hi', { signal: stop.signal });
      setTimeout(() => stop.abort(), 20);
      await assert.rejects(stream.final(), { name: 'AbortError' });
    }
  ));

test('a load says what it is doing, then where the model landed', () =>
  against(
    async (_req, res) => {
      events(res);
      const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`);
      send({ progress: { phase: 'loading', device: 'cuda' } });
      for (let i = 0; i < 5; i++) {
        await wait(60);
        res.write(': working\n\n');
      }
      send({ progress: { phase: 'moving', from: 'cuda', reason: 'full' } });
      send({ loaded: { model: 'm', device: 'cpu' } });
      res.end();
    },
    async (client, url) => {
      const seen = [];
      const loaded = await client(url).load('m', {}, { onProgress: progress => seen.push(progress.phase) });
      assert.equal(loaded.device, 'cpu');
      assert.deepEqual(seen, ['loading', 'moving']);
    }
  ));

test('a load that fails after it started still throws the right error', () =>
  against(
    (_req, res) => {
      events(res);
      const error = { message: 'Too big.', code: 'model_load_error', cause: 'out_of_memory' };
      res.end(`data: ${JSON.stringify({ status: 500, error })}\n\n`);
    },
    (client, url) =>
      assert.rejects(
        client(url).load('m'),
        error => error instanceof ModelLoadError && error.reason === 'out_of_memory' && error.message === 'Too big.'
      )
  ));

const stoppedEvent = model => `data: ${JSON.stringify({ stopped: { model, reason: 'The engine stopped.' } })}\n\n`;

test('a quiet watch on the engines is no crash while the server still answers, and still hears the next one', () =>
  against(
    async (req, res) => {
      if (req.url === '/health') return res.end('{}');
      events(res);
      res.write(': working\n\n');
      await wait(900); // over four times the limit, as after a laptop slept
      res.write(stoppedEvent('chat'));
    },
    async (client, url) => {
      const watching = client(url).stopped();
      const { value } = await watching.next();
      assert.equal(value.model, 'chat');
      await watching.return();
    }
  ));

test('a watch on the engines ends when the server itself no longer answers', () =>
  against(
    (req, res) => {
      if (req.url === '/v1/events') events(res).write(': working\n\n');
    },
    (client, url) => assert.rejects(client(url).stopped().next(), ConnectionError)
  ));

test('a caller that takes one and leaves ends the asking too', () => {
  let asked = 0;
  return against(
    (req, res) => {
      if (req.url === '/health') {
        asked++;
        return res.end('{}');
      }
      events(res);
      res.write(stoppedEvent('chat'));
    },
    async (client, url) => {
      const stop = new AbortController();
      const { value } = await client(url).stopped({ signal: stop.signal }).next();
      assert.equal(value.model, 'chat');
      stop.abort();
      const before = asked;
      await wait(700); // over three times the limit
      assert.equal(asked, before);
    }
  );
});
