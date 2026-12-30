// Chat on the Intel NPU, through the real SDK, gateway and loader. Fake: the two engine programs and the driver's version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ogai } from '../../sdk-js/dist/index.js';
import { Gateway, IntelNpu, LemonadeProcess, lemonadeConfig, listen, readEngineFolder, serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const PROGRAM = fileURLToPath(new URL('./fake-openvino.mjs', import.meta.url));
const GOOD_DRIVER = '32.0.100.5600';
const COMPILING = /compiling \(first use/;

/** An engine folder with the NPU's build in it. */
function npuEngines(options) {
  const engines = fakeEngines(options);
  const bin = path.join(engines.dir, 'bin', 'llama-openvino');
  fs.mkdirSync(bin, { recursive: true });
  const program = path.join(bin, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  const run = [process.execPath, PROGRAM, engines.dir].map(part => JSON.stringify(part)).join(' ');
  fs.writeFileSync(program, `#!/bin/sh\nexec ${run} "$@"\n`, { mode: 0o755 });
  return { ...engines, program, cacheDir: path.join(engines.dir, 'npu-cache') };
}

async function withNpu(use, { driver = GOOD_DRIVER, engines = npuEngines() } = {}) {
  const at = name => path.join(engines.dir, name);
  const folder = readEngineFolder(engines.dir);
  const npuOf = () =>
    new IntelNpu({
      program: engines.program,
      cacheDir: engines.cacheDir,
      env: process.env,
      driver: async () => driver,
      lookEveryMs: 20
    });
  const npu = npuOf();
  const lemonade = new LemonadeProcess(folder, { workDir: engines.home, chip: 'vulkan' });
  const gateway = new Gateway({ host: await lemonade.start(), npu });
  const server = await listen(gateway, 0, '127.0.0.1');
  const ai = new Ogai({ baseURL: `http://127.0.0.1:${server.address().port}` });
  const add = async (name, labels) => {
    fs.writeFileSync(at(`${name}.gguf`), name);
    await ai.pull(name, { recipe: 'llamacpp', checkpoint: at(`${name}.gguf`), labels });
  };
  const compiles = () =>
    fs.existsSync(at('compiles.jsonl'))
      ? fs
          .readFileSync(at('compiles.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
      : [];
  try {
    await add('chat');
    await use({ ai, add, npu, npuOf, engines, compiles, at });
  } finally {
    fs.rmSync(at('hold'), { force: true });
    await npu.stop();
    server.closeAllConnections();
    server.close();
    await lemonade.stop();
  }
}

async function until(check) {
  for (let i = 0; i < 400 && !(await check()); i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(await check());
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const ON_NPU = { device: 'intel-npu', context: 8192 };

test('while the NPU compiles a model, the next chip answers and says why; then the NPU takes it', () =>
  withNpu(async ({ ai, compiles, at }) => {
    fs.writeFileSync(at('hold'), '');
    const meanwhile = await ai.load('chat', { ...ON_NPU, allow_fallbacks: true });
    assert.equal(meanwhile.device, 'vulkan');
    assert.equal(meanwhile.fallback_from[0].device, 'intel-npu');
    assert.match(meanwhile.fallback_from[0].reason, COMPILING);
    fs.rmSync(at('hold'));
    await until(async () => (await ai.load('chat', { ...ON_NPU, allow_fallbacks: true })).device === 'intel-npu');
    const [compile, ...more] = compiles();
    assert.deepEqual(more, [], 'one compile was enough');
    assert.equal(compile.device, 'NPU');
    assert.ok(!alive(compile.pid), 'its own server is gone');
  }));

test('asked again while it compiles, the model stays where it is', () =>
  withNpu(async ({ ai, engines, at }) => {
    fs.writeFileSync(at('hold'), '');
    const asked = { ...ON_NPU, allow_fallbacks: true, parallel: 'auto', shared_context: true };
    const first = await ai.load('chat', asked);
    const { length } = engines.calls('/api/v1/load');
    assert.deepEqual(await ai.load('chat', asked), first);
    assert.equal(engines.calls('/api/v1/load').length, length, 'nothing was loaded again');
    fs.rmSync(at('hold'));
    await until(async () => (await ai.load('chat', asked)).device === 'intel-npu');
  }));

test('a load that may go nowhere else waits for the compile', () =>
  withNpu(async ({ ai, engines, compiles }) => {
    assert.equal((await ai.load('chat', ON_NPU)).device, 'intel-npu');
    assert.equal(engines.calls('/api/v1/load').length, 1);
    const { argv } = compiles()[0];
    for (const flag of engines.calls('/api/v1/load')[0].llamacpp_args.split(' ')) assert.ok(argv.includes(flag), flag);
    assert.equal(argv[argv.indexOf('-c') + 1], '8192');
  }));

test('unnamed, the NPU comes after the graphics chip and before the processor', async () => {
  await withNpu(async ({ ai }) => assert.equal((await ai.load('chat', { context: 8192 })).device, 'vulkan'));
  const noGraphics = () => npuEngines({ chips: ['cpu'] });
  await withNpu(
    async ({ ai, add }) => {
      const first = await ai.load('chat', { context: 8192 });
      assert.equal(first.device, 'cpu', 'the processor answers while the NPU compiles');
      assert.match(first.fallback_from[0].reason, COMPILING);
      await until(async () => (await ai.load('chat', { context: 8192 })).device === 'intel-npu');
      await add('search', ['embeddings']);
      assert.equal((await ai.load('search', { context: 8192 })).device, 'cpu');
    },
    { engines: noGraphics() }
  );
  // No NPU at all, then one whose driver is too old.
  for (const driver of [null, '32.0.100.1'])
    await withNpu(
      async ({ ai, compiles }) => {
        const { device, fallback_from } = await ai.load('chat', { context: 8192 });
        assert.deepEqual([device, fallback_from, compiles()], ['cpu', [], []], String(driver));
      },
      { engines: noGraphics(), driver }
    );
});

test('a model just downloaded is made ready before anyone loads it', () =>
  withNpu(async ({ ai, engines, compiles, at }) => {
    await ai.prepare('chat', { context: 8192, parallel: 1 });
    await until(() => fs.existsSync(path.join(at('npu-cache'), 'ready')));
    assert.deepEqual(engines.calls('/api/v1/load'), [], 'nothing was loaded for it');
    const { device } = await ai.load('chat', { ...ON_NPU, parallel: 1, allow_fallbacks: true });
    assert.equal(device, 'intel-npu', 'its first load has nothing to wait for');
    assert.equal(compiles().length, 1);
    await assert.rejects(ai.prepare('chat', { context: 'lots' }), /context/);
  }));

test('what is made ready is what the NPU loads, however many chats the graphics chip takes', () =>
  withNpu(async ({ ai, compiles, at }) => {
    const shared = { context: 8192, parallel: 'auto', shared_context: true };
    await ai.load('chat', shared);
    await until(() => fs.existsSync(path.join(at('npu-cache'), 'ready')));
    assert.equal((await ai.load('chat', { ...shared, device: 'intel-npu' })).device, 'intel-npu');
    assert.equal(compiles().length, 1);
  }));

test('a chat model loaded elsewhere is made ready for the NPU meanwhile; a search model is not', () =>
  withNpu(async ({ ai, add, compiles, npuOf, at }) => {
    await add('search', ['embeddings']);
    await ai.load('search', { context: 8192 });
    await ai.load('chat', { context: 8192 });
    await until(() => fs.existsSync(path.join(at('npu-cache'), 'ready')));
    assert.deepEqual(
      compiles().map(({ model }) => model),
      ['chat.gguf']
    );
    const { llamacpp_args } = { llamacpp_args: compiles()[0].argv.slice(compiles()[0].argv.indexOf('-lv')).join(' ') };
    const load = { main: at('chat.gguf'), options: { ctx_size: 8192, parallel_requests: 1, llamacpp_args } };
    assert.equal(await npuOf().notReady(load, false), undefined, 'still ready after a restart');
    const other = { ...load, options: { ...load.options, ctx_size: 4096 } };
    assert.match(await npuOf().notReady(other, false), COMPILING, 'another context is another compile');
  }));

test('one compile runs at a time, and one somebody waits for goes first', () =>
  withNpu(async ({ npu, at, compiles }) => {
    const load = name => {
      fs.writeFileSync(at(name), name);
      return { main: at(name), options: { ctx_size: 8192, parallel_requests: 1 } };
    };
    fs.writeFileSync(at('hold'), '');
    await npu.prepare(load('first'));
    await npu.prepare(load('second'));
    await until(() => compiles().length === 1);
    const asked = npu.notReady(load('asked'), true);
    fs.rmSync(at('hold'));
    assert.equal(await asked, undefined);
    await until(() => compiles().length === 3);
    assert.deepEqual(
      compiles().map(({ model }) => model),
      ['first', 'asked', 'second']
    );
  }));

test('a compile that failed is told, and not tried again until the file is another one', () =>
  withNpu(async ({ ai, compiles, at }) => {
    fs.writeFileSync(at('fails'), 'ggml_openvino: failed to allocate buffer: out of memory\n');
    await assert.rejects(ai.load('chat', ON_NPU), /NPU compile failed: .*memory/i);
    fs.rmSync(at('fails'));
    await assert.rejects(ai.load('chat', ON_NPU), /NPU compile failed/);
    assert.equal(compiles().length, 1);
    fs.writeFileSync(at('chat.gguf'), 'downloaded again');
    assert.equal((await ai.load('chat', ON_NPU)).device, 'intel-npu');
  }));

test('a compile that kept nothing is a failure, not a model that is ready', () =>
  withNpu(async ({ ai, at }) => {
    fs.writeFileSync(at('writes-nothing'), '');
    await assert.rejects(ai.load('chat', ON_NPU), /wrote no compiled model/);
  }));

test('stopping ends a compile, and the next start may do it again', () =>
  withNpu(async ({ npu, npuOf, at, compiles }) => {
    const load = { main: at('chat.gguf'), options: { ctx_size: 8192 } };
    fs.writeFileSync(at('hold'), '');
    await npu.prepare(load);
    await until(() => compiles().length === 1);
    await npu.stop();
    assert.ok(!alive(compiles()[0].pid));
    fs.rmSync(at('hold'));
    const next = npuOf();
    assert.equal(await next.notReady(load, true), undefined);
  }));

test('an old driver, or no NPU, is said before anything is compiled', async () => {
  await withNpu(
    async ({ ai, compiles }) => {
      await assert.rejects(ai.load('chat', ON_NPU), { reason: 'gpu_unsupported', message: /driver is 32\.0\.100\.1/ });
      assert.deepEqual(compiles(), []);
    },
    { driver: '32.0.100.1' }
  );
  await withNpu(({ ai }) => assert.rejects(ai.load('chat', ON_NPU), /no Intel NPU/), { driver: null });
});

test('the engine service is told where the NPU build is, and stays on the graphics chip', () => {
  const { dir, program } = npuEngines();
  const { llamacpp } = lemonadeConfig(readEngineFolder(dir), 'vulkan', 1, 2);
  assert.equal(llamacpp['intel-npu_bin'], program);
  assert.notEqual(llamacpp.backend, 'intel-npu');
});

test('a server started the usual way answers for a computer with no NPU', async () => {
  const engines = npuEngines();
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    fs.writeFileSync(path.join(engines.dir, 'chat.gguf'), 'x');
    await ai.pull('chat', { recipe: 'llamacpp', checkpoint: path.join(engines.dir, 'chat.gguf') });
    const { device, fallback_from } = await ai.load('chat', { ...ON_NPU, allow_fallbacks: true });
    assert.equal(device, 'vulkan');
    assert.equal(fallback_from[0].device, 'intel-npu');
  } finally {
    await server.stop();
  }
});

test('"npu" or "gpu" asks for a kind of chip: the work runs there when it can, and says why when it does not', () =>
  withNpu(
    async ({ ai }) => {
      const on = async device => (await ai.chat('Hello', { model: 'chat', device })).ran_on;
      const gpu = await on('gpu');
      assert.deepEqual([gpu.device, gpu.fallback_from], ['vulkan', []]);
      const npu = await on('npu');
      assert.equal(npu.device, 'vulkan');
      assert.match(npu.fallback_from[0].reason, /NPU/);
    },
    { engines: npuEngines({ chats: { 'chat.gguf': {} } }) }
  ));
