import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  VLLM_INSTALL_BYTES,
  VllmInstall,
  VllmProcess,
  freeBytes,
  installVllm,
  repoFormat,
  runOnVllm,
  serveArgs,
  vllmBody,
  vllmTwin
} from '../dist/index.js';
import { CHECK_REPORTS } from './reports-off.mjs';

test('one short name runs on llama.cpp (GGUF) or vLLM (safetensors)', () => {
  assert.deepEqual(vllmTwin('qwen3-4b', 'chat'), { hf: 'Qwen/Qwen3-4B', format: 'safetensors', gguf: 'Qwen3-4B-GGUF' });
  assert.equal(vllmTwin('Qwen/Qwen3-4B').gguf, 'Qwen3-4B-GGUF');
  assert.deepEqual(vllmTwin('Qwen/Qwen3-30B-A3B-Instruct-2507', 'chat'), {
    hf: 'Qwen/Qwen3-30B-A3B-Instruct-2507',
    format: 'safetensors'
  });
});

test('vLLM is offered for chat, embed and rerank only, and never for GGUF repos', () => {
  assert.equal(vllmTwin('qwen3-4b', 'image'), undefined);
  assert.equal(vllmTwin('Qwen/Qwen3-4B-GGUF', 'chat'), undefined);
  assert.equal(vllmTwin('lfm3', 'chat'), undefined);
  assert.equal(vllmTwin('Qwen/Qwen3-Embedding-0.6B', 'embed').format, 'safetensors');
});

test('the repo name says the quantization', () => {
  assert.equal(repoFormat('Qwen/Qwen3-4B-AWQ'), 'awq');
  assert.equal(repoFormat('Qwen/Qwen3-8B-GPTQ-Int4'), 'gptq');
  assert.equal(repoFormat('Qwen/Qwen3-4B-FP8'), 'fp8');
  assert.equal(repoFormat('Qwen/Qwen3-4B'), 'safetensors');
});

test('vllm serve: local only, our GPU share, pooling runner for embeddings and rerank', () => {
  const chat = serveArgs('Qwen/Qwen3-4B', 'chat', 9000, { gpuMemory: 0.7, maxNumSeqs: 64 });
  assert.deepEqual(chat.slice(0, 6), ['serve', 'Qwen/Qwen3-4B', '--host', '127.0.0.1', '--port', '9000']);
  assert.ok(chat.join(' ').includes('--gpu-memory-utilization 0.7'));
  assert.ok(chat.join(' ').includes('--max-num-seqs 64'));
  assert.ok(!chat.includes('--runner'));
  assert.ok(serveArgs('Qwen/Qwen3-Embedding-0.6B', 'embed', 9000, {}).join(' ').includes('--runner pooling'));
  assert.ok(serveArgs('Qwen/Qwen3-Reranker-0.6B', 'rerank', 9000, {}).join(' ').includes('--runner pooling'));
});

test('the body vLLM gets is the OpenAI input with the Hugging Face id', () => {
  const body = JSON.parse(
    vllmBody('chat', 'Qwen/Qwen3-4B', {
      type: 'chat',
      model: 'qwen3-4b',
      stream: true,
      params: { max_tokens: 16 },
      input: { type: 'chat', messages: [{ role: 'user', content: 'hi' }] }
    })
  );
  assert.deepEqual(body, {
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 16,
    model: 'Qwen/Qwen3-4B',
    stream: true
  });
});

/** A real HTTP response to write into, read back as JSON. */
async function reply(run) {
  const server = http.createServer(async (_req, res) => run(res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/`);
  const out = { status: res.status, headers: res.headers, body: await res.json() };
  server.close();
  return out;
}

const step = { runtime: 'vllm', device: 'cuda', format: 'safetensors', bytes: 0 };
const request = { type: 'chat', model: 'qwen3-4b', input: { messages: [{ role: 'user', content: 'hi' }] } };

test('vLLM missing with installing off: handed to the next engine with the reason, nothing answered', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-vllm-'));
  const vllm = new VllmProcess({ home, install: false });
  let handedBack;
  const { body } = await reply(async res => {
    handedBack = await runOnVllm(vllm, step, 'chat', 'Qwen/Qwen3-4B', request, res, { canMove: true });
    res.end('{}');
  });
  assert.deepEqual(body, {});
  assert.equal(handedBack.type, 'engine_unavailable');
  assert.match(handedBack.message, /vLLM is not installed .*installing it is off/);
});

test('vLLM as the last step: the reply says why, with what was tried before', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-vllm-'));
  const vllm = new VllmProcess({ home, install: false });
  const before = [{ runtime: 'llama.cpp', device: 'cuda', reason: 'could not load Qwen3-4B-GGUF on cuda' }];
  const { status, body } = await reply(res => runOnVllm(vllm, step, 'chat', 'Qwen/Qwen3-4B', request, res, { before }));
  assert.equal(status, 503);
  assert.match(body.error.message, /not installed/);
  assert.deepEqual(body.fallback_from, before);
});

test('picked only because the machine is busy: vLLM starts for later requests, this one moves on and says so', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-vllm-'));
  const vllm = new VllmProcess({ home, install: false });
  let handedBack;
  await reply(async res => {
    handedBack = await runOnVllm(vllm, step, 'chat', 'Qwen/Qwen3-4B', request, res, { wait: false, canMove: true });
    res.end('{}');
  });
  assert.equal(handedBack.type, 'engine_starting');
  assert.match(handedBack.message, /vLLM is starting Qwen\/Qwen3-4B/);
});

/** Stand-ins for vLLM's and Hugging Face's own command-line tools (third-party programs, not our code), so the
 *  setup steps run for real without a GPU: `hf download` takes a moment, and `vllm serve` loads for a moment, then
 *  answers on /health and chat. */
function standInTools(home) {
  const bin = path.join(home, 'vllm', 'venv', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'hf'),
    `#!/usr/bin/env node\n${CHECK_REPORTS}\nsetTimeout(() => process.exit(0), 600);\n`,
    {
      mode: 0o755
    }
  );
  fs.writeFileSync(
    path.join(bin, 'vllm'),
    `#!/usr/bin/env node
${CHECK_REPORTS}
const http = require('node:http');
const args = process.argv.slice(2);
if (args[0] !== 'serve') process.exit(0);
const port = Number(args[args.indexOf('--port') + 1]);
setTimeout(() => {
  http
    .createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/version') return res.end(JSON.stringify({ version: 'stand-in' }));
      if (req.url === '/health') return res.end('{}');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hello' } }] }));
    })
    .listen(port, '127.0.0.1');
}, 800);
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(home, 'vllm', 'kernels.ok'), 'stand-in\n');
}

test('while vLLM sets up, a request that may move runs on the next engine and says why; then vLLM takes over', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-vllm-'));
  standInTools(home);
  // No Hugging Face lookups from the test: the size check finds nothing and lets the pull go ahead.
  const hub = process.env.HF_ENDPOINT;
  process.env.HF_ENDPOINT = 'http://127.0.0.1:9';
  const vllm = new VllmProcess({ home });
  try {
    let moved;
    const first = await reply(async res => {
      moved = await runOnVllm(vllm, step, 'chat', 'acme/tiny', request, res, { wait: false, canMove: true });
      res.end('{}');
    });
    assert.deepEqual(first.body, {});
    assert.equal(moved.type, 'engine_starting');
    assert.match(moved.message, /^vLLM is .+, so this ran on the next engine; vLLM takes over once it is ready\.$/);

    // Each step of the setup is named while it runs, until vLLM answers.
    const seen = new Set();
    const deadline = Date.now() + 20_000;
    for (let now = vllm.setup('acme/tiny'); now; now = vllm.setup('acme/tiny')) {
      assert.ok(Date.now() < deadline, `vLLM never got ready; last step: ${now}`);
      seen.add(now);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(seen.has('downloading acme/tiny (once)'), [...seen].join(' | '));
    assert.ok(seen.has('loading acme/tiny onto the GPU'), [...seen].join(' | '));

    const next = await reply(res =>
      runOnVllm(vllm, step, 'chat', 'acme/tiny', request, res, { wait: false, canMove: true })
    );
    assert.equal(next.status, 200);
    assert.equal(next.headers.get('x-ogai-ran-runtime'), 'vllm');
    assert.equal(next.body.choices[0].message.content, 'hello');
  } finally {
    await vllm.stop();
    if (hub === undefined) delete process.env.HF_ENDPOINT;
    else process.env.HF_ENDPOINT = hub;
  }
});

test("vLLM's setup tools start with their usage reports off too", { skip: process.platform === 'win32' }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-vllm-'));
  standInTools(home);
  const kernels = path.join(home, 'vllm', 'kernels.ok');
  fs.rmSync(kernels);
  const tools = path.join(home, 'tools');
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, 'uv'), `#!/usr/bin/env node\n${CHECK_REPORTS}\n`, { mode: 0o755 });
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = `${tools}${path.delimiter}${PATH}`;
  const said = [];
  await installVllm(new VllmInstall(home), line => said.push(line));
  assert.ok(fs.existsSync(kernels), said.join('\n'));
});

test('off Linux, vLLM says why it is off', async () => {
  const vllm = new VllmProcess({ home: os.tmpdir() });
  const offer = await vllm.engines();
  if (process.platform !== 'linux') {
    assert.equal(offer.capability, undefined);
    assert.equal(offer.unavailable[0].reason.code, 'unsupported-os');
  } else {
    assert.ok(offer.capability || offer.unavailable[0].reason.code);
  }
});

test('vLLM keeps its caches under the home and checks free disk on that disk', () => {
  const install = new VllmInstall('/srv/ogai/home');
  assert.equal(install.cache, '/srv/ogai/home/vllm/cache');
  assert.ok(freeBytes(path.join(os.tmpdir(), 'no', 'such', 'dir')) > 0);
  assert.equal(VLLM_INSTALL_BYTES, 20 * 1024 ** 3); // a fresh vLLM 0.36 install measured 20 GB, kernels and uv cache included
});
