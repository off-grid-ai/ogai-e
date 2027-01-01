import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

/** An engine folder whose service answers health checks, on its own port and on its web socket's. Its first `refusals`
 *  starts find a port taken, and say so in lemond's words. */
function engineFolder(refusals = 0, says = '[Error] (Server) Failed to bind IPv4 HTTP server') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-start-'));
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ backend: 'cpu', models: [] }));
  const starts = path.join(dir, 'starts');
  fs.writeFileSync(
    path.join(dir, 'lemond'),
    `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(starts)}, '.')
if (fs.readFileSync(${JSON.stringify(starts)}, 'utf8').length <= ${refusals}) {
  console.log(${JSON.stringify(says)})
  process.exit(1)
}
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const { websocket_port } = JSON.parse(fs.readFileSync(process.argv.at(-1) + '/config.json', 'utf8'))
for (const at of [port, websocket_port]) require('node:http').createServer((_req, res) => res.end('{}')).listen(at, '127.0.0.1')
`,
    { mode: 0o755 }
  );
  return { dir, starts: () => fs.readFileSync(starts, 'utf8').length };
}
const start = folder =>
  serve({
    engineDir: folder.dir,
    home: path.join(folder.dir, 'home'),
    port: 0,
    chip: 'cpu',
    vllm: 'off',
    log: () => {}
  });

test('two copies starting at the same moment both come up, each at its own address', async () => {
  const servers = await Promise.all([start(engineFolder()), start(engineFolder())]);
  try {
    assert.notEqual(servers[0].url, servers[1].url);
    for (const { url } of servers) assert.equal((await fetch(`${url}/health`)).status, 200);
  } finally {
    await Promise.all(servers.map(server => server.stop()));
  }
});

for (const [what, says] of [
  ['a port', undefined],
  ["its web socket's port", 'lws_socket_bind: ERROR on binding fd 1040 to port 61967 (-1 10013)']
])
  test(`${what} taken by another program just before the start is swapped for a new one`, async () => {
    const folder = engineFolder(1, says);
    const server = await start(folder);
    await server.stop();
    assert.equal(folder.starts(), 2);
  });

test('the web socket gets a port that was looked up free, and both of its ports answer', async () => {
  const folder = engineFolder();
  const server = await start(folder);
  try {
    const config = path.join(folder.dir, 'home', 'lemonade', 'config', 'config.json');
    const { port, websocket_port } = JSON.parse(fs.readFileSync(config, 'utf8'));
    assert.notEqual(port, websocket_port);
    assert.equal((await fetch(`http://127.0.0.1:${websocket_port}`)).status, 200);
  } finally {
    await server.stop();
  }
});

test('an app built as CommonJS, as most Electron apps are, loads it with require', () => {
  assert.equal(createRequire(import.meta.url)('ogai-e').serve, serve);
});

test('stop ends a reply that is still being written once its time is up, and the engine with it', async () => {
  const engines = fakeEngines({ chats: { 'chat.gguf': {} } });
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  await new Ogai({ baseURL: server.url }).pull('chat', { recipe: 'llamacpp', checkpoint: '/models/chat.gguf' });
  const reply = await fetch(`${server.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'chat', stream: true, messages: [{ role: 'user', content: 'never stop' }] })
  });
  const words = reply.body.getReader();
  assert.match(new TextDecoder().decode((await words.read()).value), /Once/);
  const began = Date.now();
  await server.stop({ finishWithinMs: 100 });
  assert.ok(Date.now() - began < 5_000, `it took ${Date.now() - began} ms`);
  assert.equal(server.lemonade.running, false);
  await assert.rejects(async () => {
    while (!(await words.read()).done);
  });
});
