// A chat model that is here twice, as a GGUF and as an MLX folder, runs on the one that was faster on this Mac.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '@ogai/sdk';
import { Gateway, LemonadeProcess, listen, readEngineFolder } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const SIZES = { block_count: 28, embedding_length: 2048, feed_forward_length: 6144, 'attention.head_count': 16 };

/** A GGUF file's header, as llama.cpp writes one. */
function gguf(name, sizes = SIZES) {
  const u32 = value => Buffer.from(Uint32Array.of(value).buffer);
  const u64 = value => Buffer.from(BigUint64Array.of(BigInt(value)).buffer);
  const text = value => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  const word = (key, value) => Buffer.concat([text(key), u32(8), text(value)]);
  const number = (key, value) => Buffer.concat([text(key), u32(4), u32(value)]);
  const values = [
    word('general.architecture', 'qwen3'),
    word('general.name', name),
    ...Object.entries(sizes).map(([key, value]) => number(`qwen3.${key}`, value))
  ];
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(values.length), ...values]);
}

const GGUF = 'Qwen3-1.7B-Q4_K_M.gguf';
const MLX = 'Qwen3-1.7B-4bit';
const ask = (ai, model, more = {}) =>
  ai.run({ type: 'chat', model, input: { messages: [{ role: 'user', content: 'Hello' }] }, ...more });

async function withTwins(
  chats,
  use,
  { ready = true, choices, known, file = GGUF, named = 'Qwen3 1.7B Instruct', names } = {}
) {
  const engines = fakeEngines({ chips: ['metal', 'cpu'], chats });
  engines.install('mlx', 'metal');
  const kept = path.join(engines.dir, 'mlx-choices.json');
  if (choices) fs.writeFileSync(kept, JSON.stringify(choices));
  const folder = path.join(engines.dir, MLX);
  fs.mkdirSync(folder);
  const config = { num_hidden_layers: 28, hidden_size: 2048, intermediate_size: 6144, num_attention_heads: 16 };
  fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify({ model_type: 'qwen3', ...config }));
  fs.writeFileSync(path.join(engines.dir, file), gguf(named));
  const lemonade = new LemonadeProcess(readEngineFolder(engines.dir), { workDir: engines.home, chip: 'metal' });
  const mlx = { choices: kept, known, ready: () => ready, library: () => undefined };
  const server = await listen(new Gateway({ host: await lemonade.start(), mlx }), 0, '127.0.0.1');
  const ai = new Ogai({ baseURL: `http://127.0.0.1:${server.address().port}` });
  const read = () => (fs.existsSync(kept) ? Object.values(JSON.parse(fs.readFileSync(kept, 'utf8')))[0] : undefined);
  const timed = async () => {
    for (let i = 0; i < 400 && !read(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    return read();
  };
  try {
    await ai.pull('gguf', { recipe: 'llamacpp', checkpoint: path.join(engines.dir, file), names });
    await ai.pull('mlx', { recipe: 'mlx', checkpoint: folder });
    await use({ ai, engines, read, timed });
  } finally {
    server.closeAllConnections();
    server.close();
    await lemonade.stop();
  }
}

const FASTER = { [GGUF]: { after: 40 }, [MLX]: { after: 1 } };
const KNOWN = use => ({ [`${GGUF}|${MLX}`]: { gguf: GGUF, mlx: MLX, use, measured: { at: 1 } } });

test('the first reply comes from llama.cpp; once MLX was timed faster, it takes the model', () =>
  withTwins(FASTER, async ({ ai, timed }) => {
    assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'llama.cpp');
    const found = await timed();
    assert.equal(found.use, 'mlx');
    assert.deepEqual(found.measured.mlx.right, [true, true, true]);
    const next = await ask(ai, 'gguf');
    assert.equal(next.ran_on.runtime, 'mlx');
    assert.deepEqual(next.ran_on.fallback_from, []);
  }));

for (const [what, chats] of [
  ['is no faster', { [GGUF]: { after: 1 }, [MLX]: { after: 40 } }],
  ['answers wrong', { [GGUF]: { after: 40 }, [MLX]: { wrong: true } }]
])
  test(`llama.cpp keeps a model when MLX ${what}`, () =>
    withTwins(chats, async ({ ai, timed }) => {
      await ask(ai, 'gguf');
      assert.equal((await timed()).use, 'llamacpp');
      assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'llama.cpp');
    }));

test('what was measured before is used at once, and nothing is timed again', () =>
  withTwins(
    FASTER,
    async ({ ai, engines }) => {
      assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'mlx');
      assert.equal(engines.calls('/api/v1/chat/completions').length, 1);
    },
    { choices: KNOWN('mlx') }
  ));

test('what the app measured before OGAI-E did is taken over, and a newer result is not replaced by it', async () => {
  const known = Object.values(KNOWN('mlx'));
  await withTwins(FASTER, async ({ ai }) => assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'mlx'), { known });
  await withTwins(FASTER, async ({ ai }) => assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'llama.cpp'), {
    known,
    choices: KNOWN('llamacpp')
  });
});

test('one result counts for every name the same file is listed under', () =>
  withTwins(
    FASTER,
    async ({ ai, engines }) => {
      await ai.pull('gguf-that-sees', { recipe: 'llamacpp', checkpoint: path.join(engines.dir, GGUF) });
      assert.equal((await ask(ai, 'gguf-that-sees')).ran_on.runtime, 'mlx');
    },
    { choices: KNOWN('mlx') }
  ));

test('a file whose names say nothing is matched by another name the model goes by', async () => {
  const file = 'checkpoint.gguf';
  const chats = { [file]: { after: 40 }, [MLX]: { after: 1 } };
  const found = { ...KNOWN('mlx')[`${GGUF}|${MLX}`], gguf: file };
  const told = { file, named: 'Dense F32', choices: { [`${file}|${MLX}`]: found } };
  const runs =
    expected =>
    async ({ ai }) =>
      assert.equal((await ask(ai, 'gguf')).ran_on.runtime, expected);
  await withTwins(chats, runs('llama.cpp'), told);
  await withTwins(chats, runs('mlx'), { ...told, names: ['Qwen3-1.7B-GGUF'] });
});

test('someone who names llama.cpp gets it, and nothing is timed for them', () =>
  withTwins(
    FASTER,
    async ({ ai, engines }) => {
      const named = { engine: 'llama.cpp', provider: { allow_fallbacks: true } };
      assert.equal((await ask(ai, 'gguf', named)).ran_on.runtime, 'llama.cpp');
      assert.equal(engines.calls('/api/v1/chat/completions').length, 1);
    },
    { choices: KNOWN('mlx') }
  ));

test("OpenAI's chat route runs the copy it names, and nothing is timed for it", () =>
  withTwins(
    FASTER,
    async ({ ai, engines }) => {
      const send = model =>
        fetch(`${ai.baseURL}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }] })
        }).then(reply => reply.json());
      assert.equal((await send('gguf')).ran_on.runtime, 'llama.cpp');
      assert.equal((await send('mlx')).ran_on.runtime, 'mlx');
      assert.equal(engines.calls('/api/v1/chat/completions').length, 2);
    },
    { choices: KNOWN('mlx') }
  ));

test('which copy would run can be asked without running it, and a pair be timed after a reply', () =>
  withTwins(FASTER, async ({ ai, timed }) => {
    const pair = { gguf: 'gguf', mlx: 'mlx' };
    assert.deepEqual(await ai.copyToRun('gguf'), { model: 'gguf', ...pair });
    assert.deepEqual(await ai.copyToRun('mlx'), { model: 'mlx', ...pair });
    await ai.load('gguf');
    await ai.copyToRun('gguf', { time: true });
    await timed();
    assert.deepEqual(await ai.copyToRun('gguf'), { model: 'mlx', ...pair });
  }));

test('MLX that is not set up takes no model on its own', () =>
  withTwins(FASTER, async ({ ai }) => assert.equal((await ask(ai, 'gguf')).ran_on.runtime, 'llama.cpp'), {
    ready: false,
    choices: KNOWN('mlx')
  }));

test('when MLX fails, llama.cpp answers with the same model and says why', () =>
  withTwins(
    { [GGUF]: {}, [MLX]: { fails: 'unsupported weights' } },
    async ({ ai }) => {
      const { ran_on } = await ask(ai, 'mlx');
      assert.equal(ran_on.runtime, 'llama.cpp');
      assert.equal(ran_on.fallback_from[0].runtime, 'mlx');
      assert.match(ran_on.fallback_from[0].reason, /unsupported weights/);
      await assert.rejects(ask(ai, 'mlx', { provider: { allow_fallbacks: false } }), /unsupported weights/);
    },
    { choices: KNOWN('mlx') }
  ));

test('an MLX copy that can not run here is found out once, and its GGUF runs instead', () =>
  withTwins({ [GGUF]: {}, [MLX]: { fails: 'unsupported weights' } }, async ({ ai, engines, timed }) => {
    await ask(ai, 'gguf');
    assert.match((await timed()).failed.reason, /unsupported weights/);
    const before = engines.calls('/api/v1/chat/completions').length;
    assert.equal((await ask(ai, 'mlx')).ran_on.runtime, 'llama.cpp');
    assert.equal(engines.calls('/api/v1/chat/completions').length, before + 1, 'MLX was not tried again');
  }));
