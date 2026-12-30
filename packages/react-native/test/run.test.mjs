// run(), load() and unload() as an app calls them. Everything here is the real package and the real router; only what
// the phone supplies is faked: the native engine, its file system and the chip's name.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The phone under test: its chip, the engine's behaviour, and what the engine was asked to do. */
let phone;

class Context {
  constructor(params) {
    this.params = params;
    const [device] = params.devices ?? ['Metal'];
    const landed = phone.landsOn?.(params) ?? device;
    this.devices = [landed];
    this.gpu = landed !== 'CPU';
    this.reasonNoGPU = phone.reasonNoGPU ?? '';
    this.gpuFallbackFrom = '';
    this.model = {
      nEmbd: 384,
      nParams: 600e6,
      metadata: {
        'general.architecture': 'qwen3',
        'qwen3.context_length': '40960',
        'tokenizer.chat_template': '<think>'
      },
      chatTemplates: { jinja: { toolUse: false, defaultCaps: { tools: true, toolCalls: false } } }
    };
    this.parallel = {
      enable: async config => phone.calls.push(['parallel', config]),
      rerank: async (_query, documents) => ({
        promise: Promise.resolve(
          documents.map((d, index) => ({ index, score: d.length })).sort((a, b) => b.score - a.score)
        )
      })
    };
  }
  async completion(params, onToken) {
    phone.calls.push(['completion', params, this]);
    this.stopped = false;
    this.busy = true;
    try {
      return await (phone.reply ?? says('Paris'))(onToken, this, params);
    } finally {
      this.busy = false;
    }
  }
  // As the real JSI does: it sets a flag and returns nothing, and does nothing when no reply is running.
  stopCompletion() {
    if (this.busy) this.stopped = true;
  }
  async getFormattedChat(messages) {
    return { prompt: `<chat ${messages.length}><assistant>` };
  }
  async tokenize(text) {
    return { tokens: text.split(' ') };
  }
  async detokenize(tokens) {
    return tokens.join(' ');
  }
  async bench() {
    if (phone.hangs) await new Promise(() => {});
    return { speedTg: 40, nGpuLayers: this.gpu ? 99 : 0 };
  }
  async embedding(text) {
    return { embedding: [text.length] };
  }
  async initMultimodal(options) {
    if (phone.brokenProjector) throw new Error('Failed to load projector');
    phone.calls.push(['projector', options]);
    return true;
  }
  async getMultimodalSupport() {
    return { vision: !!this.params.mmproj || phone.calls.some(([name]) => name === 'projector'), audio: false };
  }
  async saveSession(path) {
    phone.calls.push(['save', path]);
    phone.files.add(path);
    return 1;
  }
  async loadSession(path) {
    phone.calls.push(['restore', path]);
    return { tokens_loaded: 1, prompt: '' };
  }
  async holdState() {
    phone.calls.push(['hold']);
    return true;
  }
  async restoreHeldState() {
    phone.calls.push(['put back']);
    return true;
  }
  async clearCache() {
    phone.calls.push(['clear']);
  }
  async release() {
    assert.ok(!this.busy, 'a context was freed under a running reply');
    phone.calls.push(['release']);
  }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 1));
const ended = extra => ({
  text: '',
  content: '',
  reasoning_content: '',
  tool_calls: [],
  tokens_predicted: 2,
  tokens_evaluated: 5,
  stopped_eos: true,
  stopped_limit: 0,
  timings: { prompt_per_second: 100, predicted_per_second: 20 },
  ...extra
});
/** A reply of these words, one at a time, which stops when it is told to. */
const says =
  (...words) =>
  async (onToken, context) => {
    let content = '';
    for (const token of words) {
      await tick();
      if (context.stopped) return ended({ content, text: content, stopped_eos: false, interrupted: true });
      content += token;
      onToken({ token, content });
    }
    return ended({ content, text: content });
  };

const llama = {
  initLlama: async params => {
    phone.calls.push(['load', params]);
    await tick();
    await phone.loading?.(params);
    const refused = phone.refuses?.(params);
    if (refused) {
      phone.log?.('error', refused);
      throw new Error('Failed to load model');
    }
    return new Context(params);
  },
  getBackendDevicesInfo: async () => phone.devices,
  loadLlamaModelInfo: async () => ({ 'general.architecture': 'qwen3' }),
  toggleNativeLog: async () => {},
  addNativeLogListener: listener => {
    logListener = listener;
    return { remove: () => {} };
  }
};
let logListener;
const files = {
  CachesDirectoryPath: '/cache',
  DocumentDirectoryPath: '/documents',
  exists: async path => phone.files.has(path),
  mkdir: async () => {},
  unlink: async path => void phone.files.delete(path),
  readDir: async dir =>
    [...phone.files]
      .filter(p => p.startsWith(`${dir}/`))
      .map(path => ({ path, name: path.slice(dir.length + 1), isFile: () => true }))
};
const native = {
  Platform: {
    get OS() {
      return phone.identity.os;
    }
  },
  NativeModules: {
    OgaiDevice: { identity: async () => phone.identity },
    get OgaiProbe() {
      return phone.probe;
    }
  }
};

const load = Module._load;
const BOUNDARY = { 'react-native': native, '@ogai/llama.rn': llama, '@dr.pogodin/react-native-fs': files };
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

const GB = 1024 ** 3;
const CPU = { backend: 'CPU', type: 'cpu', deviceName: 'CPU' };
const HTP = { backend: 'HTP', type: 'gpu', deviceName: 'HTP0' };
const OPENCL = {
  backend: 'OpenCL',
  type: 'gpu',
  deviceName: 'GPUOpenCL',
  description: 'QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) 830'
};
const S25 = { os: 'android', socModel: 'SM8750', socManufacturer: 'QTI', hardware: 'qcom', totalMemoryBytes: 12 * GB };
const NORD5 = { ...S25, socModel: 'SM8635' };

let sdk;
beforeEach(() => {
  phone = {
    identity: S25,
    devices: [CPU, OPENCL, HTP],
    calls: [],
    files: new Set(),
    log: (level, line) => logListener?.(level, line)
  };
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
});

const MODEL = '/models/qwen.gguf';
const ask = (extra = {}) => ({
  type: 'chat',
  model: MODEL,
  input: { messages: [{ role: 'user', content: 'Hi' }] },
  ...extra
});
const did = name => phone.calls.filter(([call]) => call === name);

test('a reply streams its thinking and its answer apart, and says where it ran', async () => {
  phone.reply = async onToken => {
    onToken({ token: '<think>', accumulated_text: '<think>' });
    onToken({ token: 'Hm', reasoning_content: 'Hm' });
    onToken({ token: 'Pa', reasoning_content: 'Hm', content: 'Pa' });
    onToken({ token: 'ris', reasoning_content: 'Hm', content: 'Paris' });
    return ended({ text: '<think>Hm</think>Paris', content: 'Paris', reasoning_content: 'Hm' });
  };
  const words = [];
  const thoughts = [];
  const result = await sdk.run(ask({ params: { thinking: true, thinking_budget: 64 } }), {
    onToken: t => words.push(t),
    onReasoning: t => thoughts.push(t)
  });
  assert.equal(result.text, 'Paris');
  assert.equal(result.reasoning, 'Hm');
  assert.equal(result.finish_reason, 'stop');
  assert.equal(words.join(''), 'Paris', 'no thinking and no marks in the answer');
  assert.equal(thoughts.join(''), 'Hm');
  assert.equal(result.ran_on.device, 'hexagon');
  assert.equal(result.usage.completion_tokens, 2);
});

test('a reply that is only a tool call returns the call and no raw marks', async () => {
  const call = { type: 'function', id: '1', function: { name: 'weather', arguments: '{"city":"Pune"}' } };
  phone.reply = async onToken => {
    onToken({ token: '<tool_call>', accumulated_text: '<tool_call>' });
    return ended({ text: '<tool_call>{…}</tool_call>', tool_calls: [call] });
  };
  const tools = [{ type: 'function', function: { name: 'weather' } }];
  const result = await sdk.run(ask({ input: { messages: [{ role: 'user', content: 'Weather?' }], tools } }));
  assert.deepEqual(result.tool_calls, [call]);
  assert.equal(result.finish_reason, 'tool_calls');
  assert.equal(result.text, '');
});

test('a full chat on an Android GPU or NPU stops with its words kept; elsewhere it may move up', async () => {
  for (const device of ['opencl', 'hexagon']) {
    phone.reply = async onToken => {
      onToken({ token: 'Once upon', content: 'Once upon' });
      return ended({ content: 'Once upon', stopped_eos: false, tokens_evaluated: 510, tokens_predicted: 2 });
    };
    const params = { context_shift: true };
    const result = await sdk.run(ask({ device, load: { context: 512 }, params }));
    assert.equal(result.ran_on.device, device);
    assert.equal(result.finish_reason, 'context_full');
    assert.equal(result.text, 'Once upon');
    assert.equal(did('completion').at(-1)[1].ctx_shift, false, 'its driver crashes on that step');
  }
  phone.reply = undefined;
  await sdk.run(ask({ device: 'cpu', params: { context_shift: true } }));
  assert.equal(did('completion').at(-1)[1].ctx_shift, true);
});

test('an Android GPU reads in steps short enough to keep the screen moving, unless told otherwise', async () => {
  const steps = async (device, load) => {
    await sdk.load({ type: 'chat', model: MODEL, device, load });
    const [, { n_batch, n_ubatch }] = did('load').at(-1);
    return [n_batch, n_ubatch];
  };
  assert.deepEqual(await steps('opencl', { context: 4096 }), [512, 128]);
  assert.deepEqual(await steps('opencl', { context: 131072 }), [512, 64], 'its buffer fits the GPU');
  assert.deepEqual(await steps('opencl', { context: 4096, batch: 64 }), [64, 64]);
  assert.deepEqual(await steps('opencl', { context: 4096, micro_batch: 256 }), [512, 256]);
  assert.deepEqual(await steps('cpu', { context: 4096 }), [512, 512]);
});

test('a chip that will not load gives way to the next, and the reply says why', async () => {
  phone.refuses = p => (p.devices[0] === 'HTP0' ? 'no session' : undefined);
  const { ran_on } = await sdk.run(ask({ devices: ['hexagon', 'opencl', 'cpu'] }));
  assert.equal(ran_on.device, 'opencl');
  assert.equal(ran_on.planned.device, 'hexagon');
  assert.deepEqual(
    ran_on.fallback_from.map(f => f.device),
    ['hexagon']
  );
});

test('a GPU load that landed on the CPU stays there when the CPU is next, with the reason', async () => {
  phone.landsOn = () => 'CPU';
  phone.reasonNoGPU = 'Ran on the CPU: this model answers wrongly on this GPU';
  const loaded = await sdk.load({ type: 'chat', model: MODEL, devices: ['opencl', 'cpu'] });
  assert.equal(loaded.ran_on.device, 'cpu');
  assert.equal(loaded.gpu_layers, 0);
  assert.equal(loaded.moved_because, 'This model answers wrongly on this GPU.');
  assert.equal(did('load').length, 1, 'gigabytes are not loaded twice');
});

test('only the chips asked for are tried', async () => {
  phone.refuses = () => 'broken file';
  await assert.rejects(sdk.run(ask({ devices: ['cpu'] })), error => {
    assert.equal(error.tried.length, 1);
    return true;
  });
  assert.equal(did('load').length, 1);
});

test('an NPU that did not open says so when the next chip takes over, and each chip gets its own layers', async () => {
  phone.devices = [CPU, OPENCL];
  const { ran_on, gpu_layers } = await sdk.load({
    type: 'chat',
    model: MODEL,
    devices: ['hexagon', 'opencl', 'cpu'],
    load: { gpu_layers: { hexagon: 99, opencl: 24 } }
  });
  assert.equal(ran_on.device, 'opencl');
  assert.equal(gpu_layers, 24);
  assert.deepEqual(ran_on.fallback_from, [
    { runtime: 'llama.cpp', device: 'hexagon', reason: 'The engine did not open a Hexagon session on this phone.' }
  ]);
});

test('a held-back NPU opens for a model the app checked on this phone', async () => {
  phone.identity = NORD5;
  await assert.rejects(sdk.run(ask({ devices: ['hexagon'] })), /not been checked yet/);
  const { ran_on } = await sdk.run(ask({ devices: ['hexagon'], verified_devices: ['hexagon'] }));
  assert.equal(ran_on.device, 'hexagon');
});

test('a model that no chip loads fails with a cause to branch on and the engine’s own words', async () => {
  phone.refuses = () => "unknown model architecture: 'future'";
  await assert.rejects(sdk.load({ type: 'chat', model: MODEL }), error => {
    assert.equal(error.name, 'OgaiError');
    assert.equal(error.code, 'engine_outdated');
    assert.match(error.log, /unknown model architecture/);
    return true;
  });
  assert.equal(sdk.loadedModel('chat'), undefined);
});

test('a loaded model is used as it is, and loading it again changes nothing', async () => {
  const way = { type: 'chat', model: MODEL, devices: ['cpu'], load: { context: 8192, threads: 6 } };
  await sdk.load(way);
  await sdk.load(way);
  const { ran_on } = await sdk.run(ask());
  assert.equal(ran_on.device, 'cpu');
  assert.equal(did('load').length, 1);
  const [, params] = did('load')[0];
  assert.equal(params.n_ctx, 8192);
  assert.equal(params.n_threads, 6);
  const model = sdk.loadedModel('chat');
  assert.equal(model.context, 8192);
  assert.equal(model.trained_context, 40960);
  assert.equal(model.tools, true);
  await sdk.load({ ...way, load: { context: 4096 } });
  assert.equal(did('load').length, 2, 'new settings load it again');
});

test('stop keeps what was written', async () => {
  phone.reply = says('One', ' two', ' three', ' four');
  const stop = new AbortController();
  const words = [];
  const result = await sdk.run(ask(), {
    signal: stop.signal,
    onToken: t => {
      words.push(t);
      if (words.length === 2) stop.abort();
    }
  });
  assert.equal(result.finish_reason, 'stopped');
  assert.equal(result.text, 'One two');
});

test('a stop that lands before the engine starts is not lost', async () => {
  await sdk.load({ type: 'chat', model: MODEL });
  const stop = new AbortController();
  const reply = sdk.run(ask(), { signal: stop.signal });
  stop.abort();
  assert.equal((await reply).finish_reason, 'stopped');
  assert.equal(did('completion').length, 0);
});

test('unload stops the reply, waits for it, and then frees the model', async () => {
  await sdk.load({ type: 'chat', model: MODEL });
  phone.reply = says(...Array.from({ length: 500 }, () => 'a'));
  let started;
  const writing = new Promise(resolve => (started = resolve));
  const reply = sdk.run(ask(), { onToken: started });
  const waiting = sdk.run(ask());
  waiting.catch(() => {});
  await writing;
  await sdk.unload('chat');
  assert.equal((await reply).finish_reason, 'stopped');
  await assert.rejects(waiting, /unloaded/);
  assert.equal(did('release').length, 1);
  assert.equal(sdk.loadedModel('chat'), undefined);
});

test('a chip that fails part way keeps the words, and the next reply gets a fresh model', async () => {
  await sdk.load({ type: 'chat', model: MODEL });
  phone.reply = async onToken => {
    onToken({ token: 'Half', content: 'Half' });
    throw new Error('RNLlama: context needs reload (device lost)');
  };
  const cut = await sdk.run(ask());
  assert.equal(cut.text, 'Half');
  assert.equal(cut.finish_reason, 'ended_early');
  assert.equal(sdk.loadedModel('chat').ready, false);
  delete phone.reply;
  assert.equal((await sdk.run(ask())).text, 'Paris');
  assert.equal(did('load').length, 2);
  assert.equal(sdk.loadedModel('chat').ready, true);
});

test('a chip that refuses a reply before its first word gives way to the next', async () => {
  phone.reply = async (onToken, context) => {
    if (context.devices[0] === 'HTP0') throw new Error('graph failed');
    return says('Paris')(onToken, context);
  };
  const first = await sdk.run(ask({ devices: ['hexagon', 'cpu'] }));
  assert.equal(first.text, 'Paris');
  assert.equal(first.ran_on.device, 'cpu');
  assert.match(first.ran_on.fallback_from[0].reason, /graph failed/);
});

test('each chat keeps its place: a side request leaves it alone, and coming back restores it', async () => {
  await sdk.load({ type: 'chat', model: MODEL, devices: ['cpu'] });
  await sdk.run(ask({ session: 'a' }));
  assert.equal(did('hold').length, 0);
  await sdk.run(ask());
  assert.equal(did('put back').length, 1, 'a request without a chat runs beside it');
  await sdk.run(ask({ session: 'b' }));
  assert.equal(did('save').length, 1);
  assert.equal(did('restore').length, 0, 'a new chat reuses the start they share');
  await sdk.run(ask({ session: 'a' }));
  assert.equal(did('restore')[0][1], did('save')[0][1]);
});

test('saveChat keeps the open chat for the next start of the app, and never touches a reply in progress', async () => {
  await sdk.saveChat();
  await sdk.load({ type: 'chat', model: MODEL, devices: ['cpu'] });
  await sdk.run(ask());
  await sdk.saveChat();
  assert.equal(did('save').length, 0, 'a request without a chat has nothing to keep');
  await sdk.run(ask({ session: 'a' }));
  const writing = sdk.run(ask({ session: 'a' }));
  await sdk.saveChat();
  assert.equal(did('save').length, 0);
  await writing;
  await sdk.saveChat();
  assert.equal(did('save').length, 1);
});

test('on an Android GPU a chat is never put back from a file', async () => {
  await sdk.load({ type: 'chat', model: MODEL, devices: ['opencl'] });
  await sdk.run(ask({ session: 'a' }));
  await sdk.run(ask());
  await sdk.run(ask({ session: 'b' }));
  assert.equal(did('save').length + did('hold').length, 0);
});

test('a reply can be continued from its own words', async () => {
  phone.reply = says(' is Paris');
  const messages = [
    { role: 'user', content: 'Capital of France?' },
    { role: 'assistant', content: 'The capital' }
  ];
  const { text } = await sdk.run(ask({ input: { messages, continue: true } }));
  assert.equal(text, ' is Paris');
  assert.equal(did('completion')[0][1].prompt, '<chat 1><assistant>The capital');
});

test('search and ranking run beside a chat, each on its own model', async () => {
  await sdk.run(ask());
  const embed = await sdk.run({ type: 'embed', model: '/models/minilm.gguf', input: { input: ['a', 'bcd'] } });
  assert.deepEqual(embed.embeddings, [[1], [3]]);
  const rank = await sdk.run({
    type: 'rerank',
    model: '/models/reranker.gguf',
    input: { query: 'q', documents: ['short', 'much longer'] }
  });
  assert.deepEqual(rank.results[0], { index: 1, relevance_score: 11 });
  assert.equal(rank.ran_on.device, 'cpu');
  assert.ok(sdk.loadedModel('chat') && sdk.loadedModel('embed') && sdk.loadedModel('rerank'));
  const [, params] = did('load').find(([, p]) => p.pooling_type === 'rank');
  assert.equal(params.n_ubatch, params.n_ctx, 'a pair is read in one go');
});

test('a text too long to rank is the caller’s to fix, not a broken model', async () => {
  const long = Array.from({ length: 600 }, () => 'word').join(' ');
  await assert.rejects(
    sdk.run({ type: 'rerank', model: '/m.gguf', load: { context: 512 }, input: { query: 'q', documents: [long] } }),
    { status: 413 }
  );
});

test('a kind this package does not run yet says so', async () => {
  await assert.rejects(sdk.run({ type: 'video', model: 'x', input: {} }), { status: 501 });
});

/** The scores of the next word, as the engine gives them, and a text long enough to read. */
const scored = async (_onToken, _context, params) =>
  ended({
    timings: { prompt_per_second: 300, predicted_per_second: 20 },
    completion_probabilities: [{ probs: [{ tok_id: params.prompt.split(' ').length, prob: 0.9 }] }]
  });
const FIXED = { text: 'a b c d e f g h', reads: [3, 4], steps: 2, top: 5 };

test('a chip is measured as a chat would load it, one job at a time, and nothing stays loaded', async () => {
  await sdk.load({ type: 'chat', model: MODEL, device: 'opencl', load: { context: 1024 } });
  const chat = did('load').at(-1)[1];
  phone.reply = scored;
  const found = await sdk.measure({ model: MODEL, device: 'opencl', load: { context: 1024 }, ...FIXED });
  assert.deepEqual(did('load').at(-1)[1], chat);
  assert.equal(found.device, 'opencl');
  assert.equal(found.tokens_per_second, 40);
  assert.equal(found.read_tokens_per_second, 300);
  assert.deepEqual(found.prompts, ['a b c', 'a b c d', 'a b c d e', 'a b c d e f']);
  assert.deepEqual(found.scores[0], [{ id: 3, prob: 0.9 }]);
  assert.equal(sdk.loadedModel('chat'), undefined);
});

test('a chip that did not take the model is not measured on another one', async () => {
  phone.landsOn = () => 'CPU';
  await assert.rejects(sdk.measure({ model: MODEL, device: 'opencl', ...FIXED }), /did not load on opencl/);
  assert.equal(did('load').length, 1);
});

test('a chip that hangs is let go when the caller stops, and the next request runs', async () => {
  phone.hangs = true;
  const stop = new AbortController();
  const measuring = sdk.measure({ model: MODEL, device: 'opencl', ...FIXED }, { signal: stop.signal });
  setTimeout(() => stop.abort(), 5);
  await assert.rejects(measuring, { status: 499 });
  assert.equal((await sdk.run(ask())).text, 'Paris');
});

test('apart from the app, a chip reads what the CPU read, and a crash there is only an answer', async () => {
  assert.equal(sdk.canMeasureApart(), false);
  const asked = [];
  phone.probe = {
    run: async options => {
      asked.push(options);
      return phone.crashes
        ? '{"crashed":true}'
        : '{"tokensPerSecond":50,"readTokensPerSecond":500,"steps":[[[7,0.5]]]}';
    },
    stop: () => {}
  };
  assert.equal(sdk.canMeasureApart(), true);
  const request = { model: MODEL, device: 'hexagon', ...FIXED, prompts: ['a b c'], apart: true };
  const found = await sdk.measure(request);
  assert.deepEqual(found.scores, [[{ id: 7, prob: 0.5 }]]);
  assert.equal(JSON.parse(asked[0].params).devices[0], 'HTP0');
  assert.equal(asked[0].freshReads, 2);
  assert.equal(did('load').length, 0, 'the app itself never opened that chip');
  phone.crashes = true;
  await assert.rejects(sdk.measure(request), { code: 'chip_crashed' });
});

/** Loads that take this long, on a clock the test moves. */
const slowLoads = (t, seconds) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  phone.loading = params => new Promise(resolve => setTimeout(resolve, seconds(params) * 1000));
  return async total => {
    for (let at = 0; at < total; at += 1) {
      t.mock.timers.tick(1000);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
};

test('a GPU gets time to build its kernels, and a big model on a slow CPU is never cut off', async t => {
  const pass = slowLoads(t, params => (params.devices?.[0] === 'CPU' ? 400 : 75));
  const gpu = sdk.load({ type: 'chat', model: MODEL, device: 'opencl' });
  await pass(80);
  assert.equal((await gpu).ran_on.device, 'opencl');
  const cpu = sdk.load({ type: 'chat', model: '/models/big.gguf', device: 'cpu' });
  await pass(405);
  assert.equal((await cpu).ran_on.device, 'cpu');
});

test('a chip that hangs on a load gives way, and its model is freed if it turns up late', async t => {
  const pass = slowLoads(t, params => (params.devices?.[0] === 'CPU' ? 1 : 120));
  const loading = sdk.load({ type: 'chat', model: MODEL, devices: ['opencl', 'cpu'] });
  await pass(95);
  const { ran_on } = await loading;
  assert.equal(ran_on.device, 'cpu');
  assert.match(ran_on.fallback_from[0].reason, /90 seconds/);
  assert.equal(did('release').length, 0);
  await pass(30);
  assert.equal(did('release').length, 1);
});

test('a search model that hangs on the CPU is given up on', async t => {
  const pass = slowLoads(t, () => 1000);
  const loading = assert.rejects(sdk.load({ type: 'embed', model: MODEL, device: 'cpu' }), { code: 'load_timed_out' });
  await pass(32);
  await loading;
});

test('a photo part that will not load leaves a model that still chats', async () => {
  phone.brokenProjector = true;
  const mmproj = '/models/mmproj.gguf';
  const { vision } = await sdk.load({ type: 'chat', model: MODEL, mmproj, device: 'cpu' });
  assert.equal(vision, false);
  assert.equal((await sdk.run(ask({ params: { mmproj } }))).text, 'Paris');
  assert.equal(did('load').length, 1);
});

test('the finished tool calls win over the ones streamed, and streamed ones are kept when the end has none', async () => {
  const call = args => ({ type: 'function', function: { name: 'sum', arguments: args } });
  phone.reply = async onToken => {
    onToken({ tool_calls: [call('{"a":')] });
    return ended({ tool_calls: [call('{"a":1}'), call('{"a":2}')] });
  };
  const whole = await sdk.run(ask());
  assert.deepEqual(whole.tool_calls, [call('{"a":1}'), call('{"a":2}')]);
  assert.equal(whole.finish_reason, 'tool_calls');
  phone.reply = async onToken => {
    onToken({ tool_calls: [call('{"a":3}')] });
    return ended();
  };
  assert.deepEqual((await sdk.run(ask())).tool_calls, [call('{"a":3}')]);
});

test('an answer the engine could not sort is given as it was written, never blank', async () => {
  phone.reply = async onToken => {
    onToken({ token: 'Par' });
    onToken({ token: 'is' });
    return ended({ text: 'Paris' });
  };
  assert.equal((await sdk.run(ask())).text, 'Paris');
  phone.reply = async () => ended({ text: 'Paris' });
  assert.equal((await sdk.run(ask())).text, 'Paris');
});

test('why a reply ended is told apart', async () => {
  const cases = [
    [{ stopped_eos: false, stopped_word: true }, 'stop'],
    [{ stopped_eos: false, stopped_limit: 1 }, 'length'],
    [{ stopped_eos: false, stopped_limit: 1, interrupted: true }, 'stopped'],
    [{ stopped_eos: false, context_full: true }, 'context_full'],
    [{ stopped_eos: false, tokens_evaluated: 1000, tokens_predicted: 24 }, 'context_full'],
    [{ stopped_eos: false }, 'ended_early']
  ];
  for (const [end, reason] of cases) {
    phone.reply = async () => ended({ text: 'Paris', content: 'Paris', ...end });
    assert.equal((await sdk.run(ask({ load: { context: 1024 } }))).finish_reason, reason);
  }
});
