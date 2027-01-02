// Loading a model through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';
import { gguf, SIZES } from './gguf-header.mjs';

const MODEL = '/models/chat.gguf';
const NO_ROOM = 'ggml_vulkan: failed to allocate buffer: ErrorOutOfDeviceMemory: out of memory';

async function withModel(setup, use) {
  const engines = fakeEngines(setup);
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('chat', { recipe: 'llamacpp', checkpoint: MODEL });
    await use(ai, engines, server);
  } finally {
    await server.stop();
  }
}

test('a model goes on the best chip, and says how it sits there', () =>
  withModel({ chips: ['vulkan', 'cpu'] }, async ai => {
    const loaded = await ai.load('chat', { context: 8192 });
    assert.equal(loaded.device, 'vulkan');
    assert.equal(loaded.runtime, 'llama.cpp');
    assert.equal(loaded.context, 8192);
    assert.deepEqual(loaded.layers, { gpu: 25, total: 25 });
    assert.deepEqual(loaded.fallback_from, []);
    assert.equal(loaded.chat_template, '{{ messages }}');
    assert.deepEqual(await ai.loaded(), [loaded], 'the same facts for whoever asks later');
  }));

/** The llama.cpp programs of a pack with an engine for each chip, each listing the card it finds. */
function programsFor(engines, chips) {
  const places = { cuda: ['llama-cuda', 'CUDA0'], vulkan: ['llama', 'Vulkan0'], cpu: ['llama-cpu', undefined] };
  for (const chip of chips) {
    const [folder, card] = places[chip];
    const program = path.join(engines.dir, 'bin', folder, 'llama-server');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    const list = card ? `echo "  ${card}: Some card (8192 MiB, 8000 MiB free)"` : 'true';
    fs.writeFileSync(program, `#!/bin/sh\n${list}\n`, { mode: 0o755 });
  }
}

const OLD_DRIVER = 'NVIDIA driver 470.1 is too old; 525.60.13 or newer is required. Restart Lemonade after updating';

test('a chat is answered on the next chip when Lemonade refuses the card its engine can list', async () => {
  const chips = ['cuda', 'vulkan', 'cpu'];
  const engines = fakeEngines({
    chips,
    blocked: { cuda: OLD_DRIVER },
    chats: { 'chat.gguf': {} }
  });
  programsFor(engines, chips);
  const said = [];
  const log = line => said.push(line);
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('chat', { recipe: 'llamacpp', checkpoint: MODEL });
    const ask = () => ai.run({ type: 'chat', model: 'chat', input: { messages: [{ role: 'user', content: 'Hi' }] } });
    // Once with nothing loaded, and once with the model already on the chip it was loaded for.
    assert.equal((await ask()).ran_on.device, 'vulkan');
    assert.equal((await ai.load('chat', { context: 8192 })).device, 'vulkan');
    assert.equal((await ask()).ran_on.device, 'vulkan');
    assert.ok(said.some(line => /refuses cuda: NVIDIA driver 470.1 is too old/.test(line)));
  } finally {
    await server.stop();
  }
});

test('a model that does not fit on one chip moves to the next, with the reason', () =>
  withModel({ chips: ['cuda', 'vulkan', 'cpu'], refuse: { cuda: NO_ROOM, vulkan: NO_ROOM } }, async ai => {
    const seen = [];
    const loaded = await ai.load('chat', { gpu_layers: 30 }, { onProgress: step => seen.push(step) });
    assert.equal(loaded.device, 'cpu');
    assert.deepEqual(
      loaded.fallback_from.map(step => step.device),
      ['cuda', 'vulkan']
    );
    assert.match(loaded.fallback_from[0].reason, /more memory/);
    assert.deepEqual(
      seen.map(step => step.device ?? step.from),
      ['cuda', 'cuda', 'vulkan', 'vulkan', 'cpu']
    );
  }));

test('a LiteRT model the graphics card cannot start moves to the processor, and its chats stay there', async () => {
  const reason = 'litert-server: the gpu backend did not start (status 2); not falling back';
  const engines = fakeEngines({ refuse: { gpu: reason }, chats: { 'small.litertlm': {} } });
  const program = path.join(engines.dir, 'bin', 'litert-server', 'litert-server');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, '');
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('small', { recipe: 'litert', checkpoint: '/models/small.litertlm' });
    const loaded = await ai.load('small');
    assert.equal(loaded.device, 'cpu');
    assert.deepEqual(
      loaded.fallback_from.map(step => step.device),
      ['gpu']
    );
    const chat = { type: 'chat', model: 'small', input: { messages: [{ role: 'user', content: 'Hi' }] } };
    await ai.run(chat);
    await ai.run(chat);
    const tried = engines.calls('/api/v1/load').map(call => call.litert_backend);
    assert.deepEqual([tried[0], ...new Set(tried.slice(1))], ['gpu', 'cpu'], 'the card is tried once');
  } finally {
    await server.stop();
  }
});

test('a mixture of experts too big for the card reads in wide batches there, and one that fits does not', () =>
  withModel({ chips: ['vulkan', 'cpu'], refuse: { vulkan: NO_ROOM } }, async (ai, engines) => {
    const program = path.join(engines.dir, 'bin', 'llama', 'llama-server');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '#!/bin/sh\necho "  Vulkan0: Some card (8192 MiB, 8000 MiB free)"\n', { mode: 0o755 });
    const flags = async (name, experts, gigabytes, settings = {}) => {
      const file = path.join(engines.dir, `${name}.gguf`);
      fs.writeFileSync(file, gguf(name, { ...SIZES, ...(experts ? { expert_count: experts } : {}) }));
      fs.truncateSync(file, gigabytes * 2 ** 30);
      await ai.pull(name, { recipe: 'llamacpp', checkpoint: file });
      const before = engines.calls('/api/v1/load').length;
      await ai.load(name, { context: 8192, ...settings });
      return engines
        .calls('/api/v1/load')
        .slice(before)
        .map(({ llamacpp_args = '' }) => / -ub 2048|^-ub 2048/.test(llamacpp_args));
    };
    // The card has no room, so each one is tried there and then on the processor, where nothing is copied.
    assert.deepEqual(await flags('big-experts', 128, 30), [true, false]);
    assert.deepEqual(await flags('small-experts', 64, 2), [false, false]);
    assert.deepEqual(await flags('big-dense', 0, 30), [false, false]);
    assert.deepEqual(await flags('by-hand', 128, 30, { gpu_layers: 20 }), [false, false]);
  }));

test('with two cards, chats are counted on the one with room and a model is measured on the largest', () =>
  withModel({ chips: ['vulkan', 'cpu'] }, async (ai, engines) => {
    const program = path.join(engines.dir, 'bin', 'llama', 'llama-server');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    const file = path.join(engines.dir, 'real.gguf');
    fs.writeFileSync(file, gguf('real'));
    fs.truncateSync(file, 2 * 2 ** 30);
    await ai.pull('real', { recipe: 'llamacpp', checkpoint: file });
    const said = async (...cards) => {
      const lines = cards.map((memory, at) => `echo "  Vulkan${at}: Card ${at} (${memory} MiB free)"`);
      fs.writeFileSync(program, `#!/bin/sh\n${lines.join('\n')}\n`, { mode: 0o755 });
      const { parallel_max: chats } = await ai.load('real', { context: 8192, parallel: 'auto' });
      const { gpuBudgetGb } = await ai.planTogether(['real'], { context: 8192 });
      await ai.unload('real');
      return [chats, gpuBudgetGb];
    };
    const [busy, free] = ['48000 MiB, 1000', '24000 MiB, 23000'];
    const [[, size], [chats]] = [await said(busy), await said(free)];
    assert.ok(chats > 1);
    assert.deepEqual(await said(busy, free), [chats, size]);
    assert.deepEqual(await said(free, busy), [chats, size]);
  }));

test('on the CPU, layers meant for a graphics chip are not asked for', () =>
  withModel({ refuse: { vulkan: NO_ROOM } }, async (ai, engines) => {
    await ai.load('chat', { gpu_layers: 30 });
    const [first, second] = engines.calls('/api/v1/load');
    assert.match(first.llamacpp_args, /-ngl 30/);
    assert.match(second.llamacpp_args, /-ngl 0/);
  }));

test('a chip that was asked for is the only one tried, unless others are allowed', () =>
  withModel({ refuse: { vulkan: NO_ROOM } }, async (ai, engines) => {
    await assert.rejects(ai.load('chat', { device: 'vulkan' }), { reason: 'out_of_memory' });
    assert.equal(engines.calls('/api/v1/load').length, 1);
    const { device } = await ai.load('chat', { device: 'vulkan', allow_fallbacks: true });
    assert.equal(device, 'cpu');
  }));

test("one of our own packs is never tried on llama.cpp, which can't read it", () =>
  withModel({}, async (ai, engines) => {
    const file = path.join(engines.dir, 'trunk.gguf');
    const files = { trunk: 'trunk.gguf' };
    fs.writeFileSync(path.join(engines.dir, 'manifest.json'), JSON.stringify({ engine: 'nord', files }));
    await ai.pull('ours', { recipe: 'llamacpp', checkpoint: file });
    await assert.rejects(ai.load('ours'), { reason: 'engine_missing', message: /is an OGAI-E pack/ });
    assert.deepEqual(engines.calls('/api/v1/load'), []);
  }));

test('a chip this machine does not have is said to be missing, not the model to be broken', () =>
  withModel({ chips: ['vulkan', 'cpu'] }, async (ai, engines) => {
    await assert.rejects(ai.load('chat', { device: 'cuda' }), { reason: 'gpu_unsupported' });
    assert.deepEqual(engines.calls('/api/v1/load'), []);
    const loaded = await ai.load('chat', { device: 'cuda', allow_fallbacks: true });
    assert.equal(loaded.device, 'vulkan');
    assert.equal(loaded.fallback_from[0].reason, "This computer can't run models on cuda.");
  }));

test("a card with an old driver is refused for that, with NVIDIA's page", () =>
  withModel({ chips: ['cuda', 'cpu'], blocked: { cuda: OLD_DRIVER } }, ai =>
    assert.rejects(ai.load('chat', { device: 'cuda' }), {
      reason: 'gpu_unsupported',
      message: /Needs NVIDIA driver 525\.60\.13 or newer \(you have 470\.1\)\. .*www\.nvidia\.com\/drivers/
    })
  ));

test('when no chip can take it, the reason is the best chip’s own', () =>
  withModel({ refuse: { vulkan: NO_ROOM, cpu: "error: unknown model architecture: 'new'" } }, ai =>
    assert.rejects(ai.load('chat'), { reason: 'out_of_memory' })
  ));

test('a failed load names its cause and what the engine named, for an app to say in its own words', () =>
  withModel({ refuse: { vulkan: "error: unknown model architecture: 'new'", cpu: NO_ROOM } }, ai =>
    assert.rejects(ai.load('chat'), ({ body }) => {
      assert.deepEqual([body.error.cause, body.error.facts], ['engine_outdated', { architecture: 'new' }]);
      return true;
    })
  ));

test('a model without the layers for faster writing loads without it, on the same chip, and says so', () =>
  withModel(
    {
      refuse: {
        vulkan: {
          when: '--spec-type draft-mtp',
          log: "context type MTP requested but model doesn't contain MTP layers"
        }
      }
    },
    async ai => {
      const loaded = await ai.load('chat', { speculative: { kind: 'mtp' } });
      assert.equal(loaded.device, 'vulkan');
      assert.match(loaded.speculative_off, /does not support/);
      assert.deepEqual(loaded.fallback_from, []);
    }
  ));

for (const [what, refuse] of [
  ['tries no other chip', { vulkan: NO_ROOM }],
  ['gives the memory back', {}]
])
  test(`a load whose caller left ${what}`, () =>
    withModel({ refuse, takes: 300 }, async (ai, engines) => {
      await assert.rejects(ai.load('chat', {}, { signal: AbortSignal.timeout(100) }));
      // The next caller waits for the engine, as ever, and finds nothing of the load that was left.
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.deepEqual(await ai.loaded(), []);
      assert.equal(engines.calls('/api/v1/load').length, 1);
    }));

test('a second model becomes one of the model’s files, and leaves again', () =>
  withModel({}, async (ai, engines) => {
    const files = () => engines.calls('/api/v1/pull').at(-1).checkpoints;
    await ai.load('chat', { speculative: { kind: 'draft', model: '/models/small.gguf' } });
    assert.deepEqual(files(), { main: MODEL, draft: '/models/small.gguf' });
    await ai.load('chat', { speculative: { kind: 'draft', model: '/models/small.gguf' } });
    assert.equal(engines.calls('/api/v1/delete').length, 1, 'nothing to change the second time');
    await ai.load('chat');
    assert.deepEqual(files(), { main: MODEL });
  }));

test('a second model that can’t be added leaves the model as it was', () =>
  withModel({}, async ai => {
    const speculative = { kind: 'draft', model: '/models/unreadable.gguf' };
    await assert.rejects(ai.load('chat', { speculative }), /could not be read/);
    assert.equal((await ai.load('chat')).model, 'chat');
  }));

test('a model the engine downloaded is never removed to add a second one', () =>
  withModel({}, async (ai, engines) => {
    await ai.pull('hub', { recipe: 'llamacpp', checkpoint: 'org/repo:chat.gguf' });
    const speculative = { kind: 'draft', model: '/models/small.gguf' };
    await assert.rejects(ai.load('hub', { speculative }), { status: 400 });
    assert.deepEqual(engines.calls('/api/v1/delete'), []);
  }));

test('a model kept loaded is held in memory until it is loaded without that', () =>
  withModel({}, async ai => {
    assert.equal((await ai.load('chat', { keep_loaded: true })).keep_loaded, true);
    assert.equal((await ai.load('chat')).keep_loaded, false);
  }));

test('every model asked to stay stays, and one more still comes and goes beside them', () =>
  withModel({}, async ai => {
    const names = ['chat', 'points', 'decides', 'passing', 'passing by'];
    for (const name of names.slice(1)) await ai.pull(name, { recipe: 'llamacpp', checkpoint: `/models/${name}.gguf` });
    for (const name of names.slice(0, 3)) await ai.load(name, { keep_loaded: true });
    for (const name of names.slice(3)) await ai.load(name);
    const kept = (await ai.loaded()).filter(({ keep_loaded }) => keep_loaded);
    assert.deepEqual(
      kept.map(({ model }) => model),
      names.slice(0, 3)
    );
  }));

test('models planned together load with the settings the plan gave them', () =>
  withModel(
    { chips: ['cpu'], hears: { 'one.gguf': { writes: ['hello'] }, 'two.gguf': { writes: ['hello'] } } },
    async (ai, engines) => {
      const names = ['one', 'two'];
      for (const name of names) {
        const file = path.join(engines.dir, `${name}.gguf`);
        fs.writeFileSync(file, 'GGUF');
        await ai.pull(name, { recipe: 'llamacpp', checkpoint: file });
      }
      const plan = await ai.planTogether(names, { context: 2048 });
      assert.equal(plan.fits, true);
      assert.deepEqual(await ai.loaded(), [], 'planning loads nothing');
      for (const { model, settings } of plan.models) await ai.load(model, settings);
      assert.deepEqual(
        (await ai.loaded()).map(({ model, keep_loaded }) => [model, keep_loaded]),
        names.map(name => [name, true])
      );
      for (const { ctx_size, llamacpp_args } of engines.calls('/api/v1/load')) {
        assert.equal(ctx_size, 2048);
        assert.match(llamacpp_args, /--poll 0/);
      }
      // A first chat leaves each one as it was planned: loaded again for more chats, the set would no longer fit.
      const input = { messages: [{ role: 'user', content: 'hi' }] };
      for (const model of names) await ai.run({ type: 'chat', model, input });
      assert.equal(engines.calls('/api/v1/chat/completions').length, 2);
      assert.equal(engines.calls('/api/v1/load').length, 2);
      await assert.rejects(ai.planTogether(['chat']), { message: /is not a llama.cpp model on this disk/ });
    }
  ));

test('a setting that does not exist changes nothing', () =>
  withModel({}, async (ai, engines) => {
    await assert.rejects(ai.load('chat', { contxt: 1 }), { status: 400 });
    assert.deepEqual(engines.calls('/api/v1/load'), []);
  }));

/** The engine dies, or Lemonade frees the model itself, saying `log`. */
const gone = ({ host }, log) =>
  fetch(`${host.url}/test/gone`, { method: 'POST', body: JSON.stringify({ model: 'chat', log }) });

test('a model whose engine dies is reported with the reason; one that was freed is not', () =>
  withModel({}, async (ai, _engines, server) => {
    const stop = new AbortController();
    const stopped = ai.stopped({ signal: stop.signal });
    await ai.load('chat');
    const next = stopped.next();
    await ai.load('chat', { context: 4096 });
    await new Promise(resolve => setTimeout(resolve, 1_200));
    await ai.unload('chat');
    await ai.load('chat');
    await new Promise(resolve => setTimeout(resolve, 1_200));
    await gone(server.lemonade, 'Evicting model: chat');
    await new Promise(resolve => setTimeout(resolve, 1_200));
    await ai.load('chat');
    await new Promise(resolve => setTimeout(resolve, 1_200));
    await gone(server.lemonade, 'ggml_vulkan: vk::DeviceLostError');
    const { value } = await next;
    assert.deepEqual([value.model, value.code], ['chat', 'gpu_fault']);
    stop.abort();
  }));

test('a model whose engine dies right after it loaded is reported to whoever listens next', () =>
  withModel({}, async (ai, _engines, server) => {
    await ai.load('chat');
    await gone(server.lemonade, 'ggml_vulkan: vk::DeviceLostError');
    const stop = new AbortController();
    const { value } = await ai.stopped({ signal: stop.signal }).next();
    assert.deepEqual([value.model, value.code], ['chat', 'gpu_fault']);
    stop.abort();
  }));

test('a reply the engine did not finish ends as an error, with what came before it', () =>
  withModel({}, async ai => {
    await ai.load('chat');
    const messages = [{ role: 'user', content: 'die half way' }];
    const reply = await ai.run({ type: 'chat', model: 'chat', input: { messages }, stream: true });
    await assert.rejects(reply.final(), { code: 'engine_stopped' });
    assert.equal(reply.text, 'Half');
  }));

test('a streamed reply names the model as it was asked for, never by the path of its file', () =>
  withModel({}, async (ai, _engines, server) => {
    await ai.load('chat');
    const reply = await fetch(`${server.url}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'chat', stream: true, messages: [{ role: 'user', content: 'die half way' }] })
    });
    const said = await reply.text();
    assert.match(said, /"content":"Half".*"model":"chat"/);
    assert.doesNotMatch(said, /\/disk\//);
  }));

test('a redirect from an engine is an error, and is never followed', () =>
  withModel({}, async (ai, engines) => {
    await ai.load('chat');
    const input = { messages: [{ role: 'user', content: 'send me elsewhere' }] };
    await assert.rejects(ai.run({ type: 'chat', model: 'chat', input }), { status: 502 });
    assert.deepEqual(engines.calls('/elsewhere'), []);
  }));

test('a raw prompt and the chat template go to the engine that holds the model', () =>
  withModel({}, async ai => {
    await assert.rejects(ai.complete('chat', { prompt: 'x' }), { status: 409 });
    await ai.load('chat');
    const reply = await ai.complete('chat', { prompt: 'Yes or no:', grammar: 'root ::= [YN]' });
    assert.deepEqual(reply.asked, { prompt: 'Yes or no:', grammar: 'root ::= [YN]' });
    const prompt = await ai.renderPrompt('chat', { messages: [{ role: 'user', content: 'Hi' }] });
    assert.equal(prompt, '<|user|>Hi<|assistant|>');
  }));

test('what only llama-server knows is asked of the engine that holds the model, named in the address', () =>
  withModel({}, async (ai, _engines, server) => {
    await ai.load('chat');
    const props = await (await fetch(`${server.url}/props?model=chat`)).json();
    assert.equal(props.chat_template, '{{ messages }}');
    const streamed = await fetch(`${server.url}/v1/completions?model=chat`, {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Once', stream: true })
    });
    assert.match(streamed.headers.get('content-type'), /event-stream/);
    assert.equal(await streamed.text(), 'data: {"text":"Once"}\n\ndata: [DONE]\n\n');
  }));

test("every text route of the chat engine answers, by the model's name and never by its file", () =>
  withModel({}, async ai => {
    await ai.load('chat');
    const messages = [{ role: 'user', content: 'Hi' }];
    for (const route of ['/v1/messages', '/v1/responses', '/v1/messages/count_tokens']) {
      const reply = await ai.pass(route, { method: 'POST', body: JSON.stringify({ model: 'chat', messages }) });
      assert.equal(reply.status, 200, route);
      const said = await reply.text();
      assert.match(said, /"model":"chat"/, route);
      assert.doesNotMatch(said, /models\/chat\.gguf/, route);
    }
  }));

test("llama-server's short name for the chat route is the same chat", () =>
  withModel({ chats: { [path.basename(MODEL)]: {} } }, async ai => {
    const messages = [{ role: 'user', content: 'The capital of France?' }];
    for (const route of ['/chat/completions', '/v1/chat/completions']) {
      const reply = await ai.pass(route, { method: 'POST', body: JSON.stringify({ model: 'chat', messages }) });
      // A route of the engine's own would refuse the first: nothing is in memory yet.
      assert.equal(reply.status, 200, route);
      const { model, choices, ran_on } = await reply.json();
      assert.deepEqual([model, choices[0].message.content, ran_on?.device], ['chat', 'Paris', 'vulkan'], route);
    }
  }));

test("an engine's route gets the caller's own query, and a list as it was sent", () =>
  withModel({}, async ai => {
    await ai.load('chat');
    const slots = await (await ai.pass('/slots?model=chat&fail_on_no_slot=1')).json();
    assert.deepEqual(slots, { query: '?fail_on_no_slot=1' });
    const adapters = [{ id: 0, scale: 0.5 }];
    const set = await ai.pass('/lora-adapters?model=chat', { method: 'POST', body: JSON.stringify(adapters) });
    assert.deepEqual(await set.json(), { got: adapters });
  }));

test('a request passed on gets its reply as it is, refusals too', () =>
  withModel({}, async ai => {
    const body = JSON.stringify({ model: 'chat', prompt: 'x' });
    const refused = await ai.pass('/completion', { method: 'POST', body });
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error.message, /not in memory/);
    assert.equal((await ai.pass('/v1/nothing')).status, 404);
  }));

test('the engine counts the chats when asked to, and says how many it could hold', () =>
  withModel({ chips: ['vulkan', 'cpu'] }, async (ai, engines) => {
    const loaded = await ai.load('chat', { context: 8192, parallel: { up_to: 2 } });
    assert.ok(loaded.parallel_max >= 2);
    assert.match(engines.calls('/api/v1/load')[0].llamacpp_args, /--parallel 2 --kv-unified/);
    await ai.load('chat', { context: 8192, parallel: 'auto' });
    assert.equal(engines.calls('/api/v1/unload').length, 1, 'its own memory is free again before it is counted');
    await assert.rejects(ai.load('chat', { parallel: { up_to: 0 } }), /parallel.up_to/);
  }));

test('an engine that refuses in plain words is quoted in those words, streamed or not', () =>
  withModel({}, async ai => {
    await ai.load('chat');
    const input = { messages: [{ role: 'user', content: 'refuse in words' }] };
    for (const stream of [false, true])
      await assert.rejects(ai.run({ type: 'chat', model: 'chat', input, stream }), {
        message: 'The engine is busy.',
        status: 500
      });
  }));

test("a Mac's chat model runs on the processor when asked, with no graphics chip opened, and goes back", () =>
  withModel({ chips: ['metal'] }, async (ai, engines) => {
    const cpu = await ai.load('chat', { device: 'cpu' });
    assert.deepEqual([cpu.device, cpu.layers], ['cpu', { gpu: 0, total: 25 }]);
    assert.deepEqual(await ai.loaded(), [cpu]);
    assert.equal((await ai.load('chat', { device: 'metal' })).device, 'metal');
    const [first, second] = engines.calls('/api/v1/load');
    assert.deepEqual([first.llamacpp_backend, first.llamacpp_device], ['metal', 'none']);
    assert.match(first.llamacpp_args, /-ngl 0/);
    assert.deepEqual([second.llamacpp_backend, second.llamacpp_device], ['metal', 'auto']);
  }));

test('a Mac chat model that does not fit on the graphics chip moves to the processor', () =>
  withModel({ chips: ['metal'], refuse: { metal: { when: '-ngl 30', log: NO_ROOM } } }, async ai => {
    const { device, fallback_from } = await ai.load('chat', { gpu_layers: 30 });
    assert.equal(device, 'cpu');
    assert.deepEqual(
      fallback_from.map(step => step.device),
      ['metal']
    );
  }));

test('the server tells you how to use it at /docs, with its own address in every example', () =>
  withModel({}, async (_ai, _engines, server) => {
    const page = await fetch(`${server.url}/docs`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.ok((await page.text()).includes(`curl ${server.url}/v1/run`));
  }));
