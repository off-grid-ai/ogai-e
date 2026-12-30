import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../dist/index.js';

/** An engine folder whose service answers health checks. Its first `refusals` starts find their port taken. */
function engineFolder(refusals = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-start-'));
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ backend: 'cpu', models: [] }));
  const starts = path.join(dir, 'starts');
  fs.writeFileSync(
    path.join(dir, 'lemond'),
    `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(starts)}, '.')
if (fs.readFileSync(${JSON.stringify(starts)}, 'utf8').length <= ${refusals}) {
  console.log('[Error] (Server) Failed to bind IPv4 HTTP server')
  process.exit(1)
}
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
require('node:http').createServer((_req, res) => res.end('{}')).listen(port, '127.0.0.1')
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

test('a port taken by another program just before the start is swapped for a new one', async () => {
  const folder = engineFolder(1);
  const server = await start(folder);
  await server.stop();
  assert.equal(folder.starts(), 2);
});

test('an app built as CommonJS, as most Electron apps are, loads it with require', () => {
  assert.equal(createRequire(import.meta.url)('ogai-e').serve, serve);
});
