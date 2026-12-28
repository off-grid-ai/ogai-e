import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadedBackend } from '../dist/lemonade/index.mjs';

/** A Lemonade that answers health and system-info with the given bodies, as lemond 340547d does for Kokoros. */
async function lemonade(loaded, recipes) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/api/v1/health')) res.end(JSON.stringify({ all_models_loaded: [loaded] }));
    else if (req.url.startsWith('/api/v1/system-info')) res.end(JSON.stringify({ recipes }));
    else res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { host: { url: `http://127.0.0.1:${server.address().port}` }, server };
}

const kokoro = { model_name: 'kokoro-82m', recipe: 'kokoro', recipe_options: {} };

test('a model loaded with no backend named ran on Lemonade’s installed default backend (Kokoros on CUDA)', async () => {
  const { host, server } = await lemonade(kokoro, {
    kokoro: { default_backend: 'cuda', backends: { cuda: { state: 'installed' }, cpu: { state: 'unsupported' } } }
  });
  assert.equal(await loadedBackend(host, 'kokoro-82m'), 'cuda');
  server.close();
});

test('a default backend that is not installed is never claimed', async () => {
  const { host, server } = await lemonade(kokoro, {
    kokoro: { default_backend: 'cuda', backends: { cuda: { state: 'unsupported' } } }
  });
  assert.equal(await loadedBackend(host, 'kokoro-82m'), undefined);
  server.close();
});
