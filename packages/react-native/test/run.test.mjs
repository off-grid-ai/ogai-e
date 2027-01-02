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
    if (phone.refusesTools && messages.some(({ role }) => role === 'tool')) throw new Error('roles must alternate');
    return { prompt: `<chat ${messages.length}><assistant>${phone.opensThinking ? '<think>\n' : ''}` };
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
    // The system gets a model's memory back, as a phone shows it.
    if (phone.memory?.availableBytes)
      phone.memory = { ...phone.memory, availableBytes: phone.memory.availableBytes + GB / 4 };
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
  loadLlamaModelInfo: async () => ({ 'general.architecture': 'qwen3', 'general.file_type': phone.fileType }),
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
  readFile: async path => {
    if (!(path in phone.disk)) throw new Error('ENOENT');
    return phone.disk[path];
  },
  writeFile: async (path, text) => {
    if (phone.diskFull) throw new Error('POSIX 28: no space left');
    phone.disk[path] = text;
  },
  unlink: async path => void phone.files.delete(path),
  readDir: async dir =>
    [...phone.files]
      .filter(p => p.startsWith(`${dir}/`))
      .map(path => ({ path, name: path.slice(dir.length + 1), size: phone.sizes?.[path], isFile: () => true }))
};
const screen = new Set();
const native = {
  AppState: {
    get currentState() {
      return phone.screen;
    },
    addEventListener: (_event, listener) => {
      screen.add(listener);
      return { remove: () => screen.delete(listener) };
    }
  },
  Platform: {
    get OS() {
      return phone.identity.os;
    }
  },
  NativeEventEmitter: class {
    addListener(event, listener) {
      const on = { event, listener };
      phone.listening.add(on);
      return { remove: () => phone.listening.delete(on) };
    }
  },
  NativeModules: {
    OgaiDevice: { identity: async () => phone.identity, memory: async () => phone.memory },
    get OgaiLiteRt() {
      return phone.litert;
    },
    get OgaiProbe() {
      return phone.probe;
    }
  }
};

/** The person leaves the app, or comes back to it. */
const appGoes = state => {
  phone.screen = state;
  for (const listener of [...screen]) listener(state);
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
    screen: 'active',
    listening: new Set(),
    files: new Set(),
    disk: {},
    log: (level, line) => logListener?.(level, line)
  };
  startApp();
});

/** A fresh start of the app: nothing it held is left but the disk. */
function startApp() {
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
}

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

const TOOL_TURNS = [
  { role: 'user', content: 'Weather?' },
  {
    role: 'assistant',
    content: 'Looking.',
    tool_calls: [{ id: '1', type: 'function', function: { name: 'weather', arguments: '{"city":"Pune"}' } }]
  },
  { role: 'tool', tool_call_id: '1', name: 'weather', content: '31 C' },
  { role: 'user', content: 'And tomorrow?' }
];
const AS_WORDS = [
  { role: 'user', content: 'Weather?' },
  { role: 'assistant', content: 'Looking.\n\n<tool_call>{"name":"weather","arguments":{"city":"Pune"}}</tool_call>' },
  { role: 'user', content: '[Tool Result: weather]\n31 C\n[End Tool Result]\n\nAnd tomorrow?' }
];
const sentTurns = async messages => {
  await sdk.run(ask({ input: { messages } }));
  return did('completion').at(-1)[1].messages;
};

test('past tool calls go in as they are, and as words to a chat format that refuses them', async () => {
  assert.deepEqual(await sentTurns(TOOL_TURNS), TOOL_TURNS);
  phone.refusesTools = true;
  assert.deepEqual(await sentTurns(TOOL_TURNS), AS_WORDS);
});

test('a tool call without its result, or with arguments nobody can read, goes in as words', async () => {
  const cut = await sentTurns(TOOL_TURNS.filter(({ role }) => role !== 'tool'));
  assert.equal(cut[1].tool_calls, undefined);
  const late = await sentTurns(TOOL_TURNS.slice(2));
  assert.deepEqual(late, [AS_WORDS[2]], 'the call was dropped when the chat was shortened');
  const broken = structuredClone(TOOL_TURNS);
  broken[1].tool_calls[0].function.arguments = '{city: Pune';
  assert.match((await sentTurns(broken))[1].content, /\{city: Pune/);
});

test('a chat ends at the marks that close a turn, and thinking is read only when it was not turned off', async () => {
  const sent = async params => {
    await sdk.run(ask({ params }));
    return did('completion').at(-1)[1];
  };
  assert.deepEqual((await sent({ stop: ['END', '</s>'] })).stop, ['</s>', '<|end|>', '<|eot_id|>', 'END']);
  assert.equal((await sent({ thinking: false })).reasoning_format, 'none');
  assert.equal((await sent({ thinking: true })).reasoning_format, 'auto');
  await sdk.run({ type: 'chat', model: MODEL, input: { prompt: 'Once' } });
  assert.equal(did('completion').at(-1)[1].stop, undefined, 'plain text has no turns');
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

/** The app dies while the engine loads: that load never returns. */
async function diesLoading(request) {
  let began;
  const loading = new Promise(resolve => (began = resolve));
  phone.loading = () => {
    began();
    return new Promise(() => {});
  };
  void sdk.load(request);
  await loading;
  phone.loading = undefined;
  startApp();
}

test('a model that closed the app on a chip stays off it, and says so, until the chip gets another try', async () => {
  const onGpu = { type: 'chat', model: MODEL, devices: ['opencl', 'cpu'] };
  await diesLoading(onGpu);
  const { ran_on } = await sdk.load(onGpu);
  assert.equal(ran_on.device, 'cpu');
  assert.deepEqual(ran_on.fallback_from.at(-1).reason, 'The GPU closed the app while loading this model before.');
  assert.equal((await sdk.load({ ...onGpu, model: '/models/other.gguf' })).ran_on.device, 'opencl');

  startApp();
  assert.deepEqual(await sdk.crashesOf(MODEL), ['opencl'], 'it is still known at the next start');
  await assert.rejects(sdk.load({ ...onGpu, devices: ['opencl'] }), /closed the app/);
  assert.equal(await sdk.forgetCrashes(['opencl', 'vulkan']), true);
  assert.equal(await sdk.forgetCrashes(['opencl', 'vulkan']), false);
  assert.equal((await sdk.load(onGpu)).ran_on.device, 'opencl');
  startApp();
  assert.deepEqual(await sdk.crashesOf(MODEL), [], 'a load that came back is no crash');
});

test('a model that ran the phone out of memory is read from its file from then on', async () => {
  const onCpu = { type: 'chat', model: MODEL, devices: ['cpu'], load: { map_weights: false } };
  await diesLoading(onCpu);
  await sdk.load(onCpu);
  const [, params] = did('load').at(-1);
  assert.equal(params.use_mmap, true);
  assert.equal(params.no_extra_bufts, true);
  // Nothing lighter is left to try, so dying again blames nobody.
  assert.deepEqual(await sdk.crashesOf(MODEL), ['copy']);
});

test('a load that is still running, or a full disk, is not a crash', async () => {
  let known;
  phone.loading = async () => {
    known = await sdk.crashesOf(MODEL);
  };
  await sdk.load({ type: 'chat', model: MODEL, device: 'opencl' });
  assert.deepEqual(known, []);
  phone.diskFull = true;
  assert.equal((await sdk.load({ type: 'chat', model: '/models/b.gguf', device: 'opencl' })).ran_on.device, 'opencl');
});

/** Load a chat model with nothing said about how, and hand back what the engine was given. */
async function loadedWith(request) {
  startApp();
  const { ran_on } = await sdk.load({ type: 'chat', model: MODEL, ...request });
  return { ...did('load').at(-1)[1], ran_on };
}

/** A phone with a Q4_K_M model of this size on it, which an Android CPU copies into memory. */
function phoneWithModel(os, memory, bytes, more = {}) {
  phone.memory = memory;
  phone.fileType = 15;
  phone.files.add(MODEL);
  phone.sizes = { [MODEL]: bytes, ...more };
  Object.keys(more).forEach(path => phone.files.add(path));
  if (os === 'ios') {
    phone.identity = { os: 'ios', machine: 'iPhone18,2', totalMemoryBytes: memory.totalBytes };
    phone.devices = [];
  }
}
const refusedForMemory = request =>
  assert.rejects(loadedWith(request), error => {
    assert.equal(error.code, 'not_enough_memory');
    assert.match(error.message, /needs about [\d.]+ GB of memory and [\d.]+ GB is free/);
    return true;
  });

test('a 12 GB iPhone loads a 9B it reads from the file, and refuses what is past its size', async () => {
  // Measured on an iPhone 17 Pro Max: 11.2 GB reported and about 5,984 MB free.
  const measured = { totalBytes: 11.2 * GB, availableBytes: 5984 * 1024 ** 2 };
  const chat = { device: 'cpu', load: { context: 4096 } };
  phoneWithModel('ios', measured, 5.63e9);
  assert.equal((await loadedWith(chat)).model, MODEL);
  phoneWithModel('ios', measured, 8.5e9);
  await refusedForMemory(chat);
  // 8 GiB is an 8.6 GB download, past the 8.4 GB a 12 GB iPhone takes.
  phoneWithModel('ios', { totalBytes: 12 * GB, availableBytes: 5 * GB }, 8 * GB);
  await refusedForMemory(chat);
  // Asked before the others go, with what they would give back: the same answer, and the same words.
  const size = { path: MODEL, context: 4096, kvCache: 'q8_0' };
  assert.match(await sdk.chatRefusal(size, 2048), /^Not enough memory: this model needs about/);
  phoneWithModel('ios', { ...measured, phoneAvailableBytes: 3 * GB }, 5.63e9);
  assert.match(await sdk.chatRefusal(size, 0), /^Not enough memory/);
  assert.equal(await sdk.chatRefusal(size, 4096), undefined, 'it loads once the others are gone');
  // Its picture reader is a copy, and has to fit in what is free.
  const eyes = { ...chat, mmproj: '/models/mmproj.gguf' };
  phoneWithModel('ios', { ...measured, availableBytes: 1500 * 1024 ** 2 }, 5.63e9, { '/models/mmproj.gguf': 0.92e9 });
  await refusedForMemory(eyes);
  // The app has room but the phone is short of pages: the GPU would hold on to them and iOS closes the app.
  phoneWithModel('ios', { ...measured, phoneAvailableBytes: 3 * GB }, 5.63e9);
  await refusedForMemory(chat);
});

test('on Android a model that does not fit as a copy is read from its file, or refused, or forced', async () => {
  const chat = { device: 'cpu', load: { context: 4096 } };
  phoneWithModel('android', { totalBytes: 12 * GB, availableBytes: 8 * GB }, 2 * GB);
  const roomy = await loadedWith(chat);
  assert.deepEqual([roomy.use_mmap, roomy.no_extra_bufts], [false, undefined]);
  phoneWithModel('android', { totalBytes: 7 * GB, availableBytes: 1.2 * GB }, 2.4 * GB);
  const tight = await loadedWith(chat);
  assert.deepEqual([tight.use_mmap, tight.no_extra_bufts], [true, true]);
  assert.equal(sdk.loadedModel('chat').low_memory, true);
  // An app may let models take less, or more.
  phoneWithModel('android', { totalBytes: 7 * GB, availableBytes: 0.3 * GB }, 2.4 * GB);
  await refusedForMemory({ ...chat, load: { ...chat.load, memory_limit_mib: 400 } });
  phoneWithModel('android', { totalBytes: 7 * GB, availableBytes: 0.3 * GB }, 5 * GB);
  await refusedForMemory(chat);
  assert.equal((await loadedWith({ ...chat, force: true })).model, MODEL);
});

test('a model that does not fit leaves the one there answering, and the old one counts as room for the new', async () => {
  phoneWithModel('android', { totalBytes: 12 * GB, availableBytes: 8 * GB }, 3 * GB, {
    '/models/big.gguf': 9 * GB,
    '/models/other.gguf': 3 * GB
  });
  await loadedWith({ device: 'cpu' });
  phone.memory = { totalBytes: 12 * GB, availableBytes: 0.5 * GB };
  await assert.rejects(sdk.load({ type: 'chat', model: '/models/big.gguf', device: 'cpu' }), {
    code: 'not_enough_memory'
  });
  assert.equal(sdk.loadedModel('chat').path, MODEL);
  assert.equal(did('release').length, 0);
  // Nor does a refused switch stop the reply being written.
  phone.reply = says('It ', 'goes ', 'on');
  const reply = sdk.run({ type: 'chat', model: MODEL, input: { prompt: 'Hi' } });
  await tick();
  await assert.rejects(sdk.load({ type: 'chat', model: '/models/big.gguf', device: 'cpu' }), {
    code: 'not_enough_memory'
  });
  assert.equal((await reply).text, 'It goes on');
  // 3 GB comes back when it goes.
  await sdk.load({ type: 'chat', model: '/models/other.gguf', device: 'cpu', load: { context: 2048 } });
  assert.equal(sdk.loadedModel('chat').low_memory, false);
});

test('left open, a load gets the threads, weights and prompt memory this phone runs best with', async () => {
  phone.memory = { totalBytes: 12 * GB, availableBytes: 4 * GB };
  phone.fileType = 2; // Q4_0, which the CPU copies into a layout of its own
  // Three slow cores, four fast ones and one a little faster: the last one shares their heat.
  [380, 380, 380, 873, 873, 873, 873, 1024].forEach((speed, core) => {
    phone.disk[`/sys/devices/system/cpu/cpu${core}/cpu_capacity`] = `${speed}\n`;
  });
  const open = await loadedWith({ device: 'cpu' });
  assert.equal(open.n_threads, 4);
  assert.equal(open.use_mmap, false, 'mapping a file that is copied anyway gains nothing');
  assert.equal(open.state_cache_budget_mb, 205);
  const said = await loadedWith({ device: 'cpu', load: { threads: 2, map_weights: true, prompt_cache_mib: 0 } });
  assert.deepEqual([said.n_threads, said.use_mmap, said.state_cache_budget_mb], [2, true, 0]);
  phone.fileType = 1;
  assert.equal((await loadedWith({ device: 'cpu' })).use_mmap, true);
  phone.fileType = 2;
  phone.memory = { totalBytes: 5 * GB, availableBytes: 0.9 * GB };
  const small = await loadedWith({ device: 'cpu' });
  assert.deepEqual([small.use_mmap, small.state_cache_budget_mb], [true, 0]);
});

test('a GPU gets a whole model that fits, a part of one that does not, and nothing on a small phone', async () => {
  phone.files.add(MODEL);
  phone.sizes = { [MODEL]: 3 * GB };
  const onGpu = { devices: ['opencl', 'cpu'] };
  phone.memory = { totalBytes: 12 * GB, availableBytes: 6 * GB };
  assert.equal((await loadedWith(onGpu)).n_gpu_layers, 99);
  phone.memory = { totalBytes: 12 * GB, availableBytes: 3.3 * GB };
  assert.equal((await loadedWith(onGpu)).n_gpu_layers, 24);
  assert.equal((await loadedWith({ ...onGpu, load: { gpu_layers: 16 } })).n_gpu_layers, 16);
  phone.memory = { totalBytes: 7 * GB, availableBytes: 3.3 * GB };
  assert.equal((await loadedWith(onGpu)).n_gpu_layers, 12);

  phone.identity = { os: 'ios', machine: 'iPhone17,1', totalMemoryBytes: 8 * GB };
  phone.devices = [];
  const onMetal = { devices: ['metal', 'cpu'] };
  phone.memory = { totalBytes: 8 * GB, availableBytes: 6 * GB };
  assert.equal((await loadedWith(onMetal)).n_gpu_layers, 99);
  phone.memory = { totalBytes: 8 * GB, availableBytes: 4 * GB };
  assert.equal((await loadedWith(onMetal)).n_gpu_layers, 79);
  phone.memory = { totalBytes: 8 * GB, availableBytes: 6 * GB, phoneAvailableBytes: 4 * GB };
  assert.equal((await loadedWith(onMetal)).n_gpu_layers, 79, 'the phone is shorter of memory than the app');
  phone.memory = { totalBytes: 8 * GB, availableBytes: 0 };
  assert.equal((await loadedWith(onMetal)).n_gpu_layers, 99, 'the simulator says 0, which is no answer');
  phone.memory = { totalBytes: 8 * GB, availableBytes: 1.5 * GB };
  const full = await loadedWith(onMetal);
  assert.equal(full.ran_on.device, 'cpu');
  assert.match(full.ran_on.fallback_from[0].reason, /not enough free memory to run this model on the GPU/);
});

test('a model in parts counts with all of them, and its picture reader takes its share', async () => {
  const parts = ['00001', '00002'].map(n => `/models/big-${n}-of-00002.gguf`);
  parts.forEach(part => phone.files.add(part));
  phone.files.add('/models/mmproj.gguf');
  phone.sizes = { [parts[0]]: 2 * GB, [parts[1]]: 2 * GB, '/models/mmproj.gguf': 1 * GB };
  phone.memory = { totalBytes: 12 * GB, availableBytes: 6 * GB };
  const whole = { model: parts[0], devices: ['opencl', 'cpu'] };
  assert.equal((await loadedWith(whole)).n_gpu_layers, 99);
  assert.equal((await loadedWith({ ...whole, mmproj: '/models/mmproj.gguf' })).n_gpu_layers, 24);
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

test('a chip the app found wrong for a model is passed over, and the reply says why', async () => {
  phone.devices = [CPU, OPENCL];
  const passed_over = [{ device: 'opencl', reason: 'The GPU answers wrongly with this model.' }];
  const named = { runtime: 'llama.cpp', ...passed_over[0] };
  for (const devices of [['opencl', 'cpu'], undefined]) {
    const { ran_on } = await sdk.run(
      ask({ ...(devices ? { devices } : {}), verified_devices: ['opencl'], passed_over })
    );
    assert.equal(ran_on.device, 'cpu');
    assert.deepEqual(ran_on.fallback_from, [named]);
    await sdk.unload('chat');
  }
  // Not named when it was never asked for, and never used even when it is the only one.
  assert.deepEqual((await sdk.run(ask({ devices: ['cpu'], passed_over }))).ran_on.fallback_from, []);
  await assert.rejects(sdk.run(ask({ devices: ['opencl'], passed_over })), /answers wrongly with this model/);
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

const IPHONE = { os: 'ios', machine: 'iPhone18,2', totalMemoryBytes: 12 * GB };
/** An iPhone whose GPU is taken away after these words, as the person leaves the app. */
const cutAfter =
  (content, thought = '') =>
  async onToken => {
    if (content || thought) onToken({ token: content || thought, content, reasoning_content: thought });
    appGoes('background');
    return ended({ content, text: content, reasoning_content: thought, tokens_predicted: 3, stopped_eos: false });
  };
const onIphone = () => {
  Object.assign(phone, { identity: IPHONE, devices: [CPU, { backend: 'MTL', type: 'gpu', deviceName: 'Metal' }] });
  startApp();
};
const until = async check => {
  for (let tries = 0; tries < 200 && !check(); tries++) await tick();
  assert.ok(check());
};

test('a reply the person leaves on iPhone waits for them, and goes on from its last word', async () => {
  onIphone();
  const parts = [cutAfter('It is the bal'), cutAfter('ance of'), says(' light')];
  phone.reply = (...args) => parts.shift()(...args);
  let shown = '';
  const reply = sdk.run(ask({ params: { max_tokens: 100, thinking: true } }), { onToken: words => (shown += words) });
  await until(() => phone.screen === 'background');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(did('completion').length, 1, 'nothing runs while the app is away');
  appGoes('active');
  await until(() => phone.screen === 'background');
  appGoes('active');
  const { text, finish_reason, usage } = await reply;
  assert.equal(text, 'It is the balance of light');
  assert.equal(shown, text);
  assert.equal(finish_reason, 'stop');
  assert.equal(usage.completion_tokens, 8);
  const [, second, third] = did('completion').map(([, params]) => params);
  assert.equal(second.prompt, '<chat 1><assistant>It is the bal');
  assert.equal(second.n_predict, 97);
  assert.equal(third.prompt, '<chat 1><assistant>It is the balance of');
  assert.equal(did('load').length, 3, 'each part has a fresh model');
  assert.equal(screen.size, 0);
});

test('one that had only thought, or not begun, is asked again when they are back', async () => {
  for (const first of [
    cutAfter('', 'Hmm'),
    async () => {
      appGoes('background');
      throw new Error('Failed to evaluate chunks');
    }
  ]) {
    phone.calls = [];
    onIphone();
    const parts = [first, says('Paris')];
    phone.reply = (...args) => parts.shift()(...args);
    const reply = sdk.run(ask());
    await until(() => phone.screen === 'background');
    appGoes('active');
    const { text, finish_reason, ran_on } = await reply;
    assert.deepEqual([text, finish_reason, ran_on.device], ['Paris', 'stop', 'metal']);
    assert.ok(did('completion')[1][1].messages, 'the whole chat is asked again');
    await sdk.unload('chat');
  }
});

test('a tool the rest of a reply asks for is a call, not words', async () => {
  onIphone();
  const parts = [
    cutAfter('Let me look. '),
    says('<tool_call>{"name":"weather","arguments":{"city":"Pune"}}</tool_call>')
  ];
  phone.reply = (...args) => parts.shift()(...args);
  const tools = [{ type: 'function', function: { name: 'weather', parameters: {} } }];
  const reply = sdk.run(ask({ input: { ...ask().input, tools } }));
  await until(() => phone.screen === 'background');
  appGoes('active');
  const { text, tool_calls, finish_reason } = await reply;
  assert.equal(text.trim(), 'Let me look.');
  assert.equal(finish_reason, 'tool_calls');
  assert.equal(tool_calls[0].function.name, 'weather');
});

test('a reply that waits for the person can be stopped, or its model unloaded, and keeps its words', async () => {
  for (const end of [({ stop }) => stop.abort(), () => void sdk.unload('chat')]) {
    onIphone();
    phone.reply = cutAfter('Half');
    const stop = new AbortController();
    const reply = sdk.run(ask(), { signal: stop.signal });
    await until(() => phone.screen === 'background');
    await new Promise(resolve => setTimeout(resolve, 20));
    end({ stop });
    const { text, finish_reason } = await reply;
    assert.deepEqual([text, finish_reason], ['Half', 'stopped']);
    await sdk.unload('chat');
    appGoes('active');
  }
});

test('a chip that fails while the person is there ends the reply early, and so does a model that will not come back', async () => {
  onIphone();
  phone.reply = async onToken => {
    onToken({ token: 'Half', content: 'Half' });
    return ended({ content: 'Half', stopped_eos: false });
  };
  assert.equal((await sdk.run(ask())).finish_reason, 'ended_early');
  phone.reply = cutAfter('Half');
  const reply = sdk.run(ask());
  await until(() => phone.screen === 'background');
  phone.refuses = () => 'out of memory';
  appGoes('active');
  const { text, finish_reason } = await reply;
  assert.deepEqual([text, finish_reason], ['Half', 'ended_early']);
});

test('a format that starts with its thinking has that closed before a reply goes on', async () => {
  phone.opensThinking = true;
  phone.reply = says(' is Paris');
  const messages = [...ask().input.messages, { role: 'assistant', content: 'The capital' }];
  await sdk.run(ask({ input: { messages, continue: true } }));
  assert.equal(did('completion')[0][1].prompt, '<chat 1><assistant><think>\n\n</think>\n\nThe capital');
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
  await assert.rejects(sdk.run({ type: 'music', model: 'x', input: {} }), { status: 501 });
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

test('a chip that fails in the middle of a tool call is known as broken, and the half call never looks whole', async () => {
  const half = {
    text: '',
    content: '',
    tool_calls: [{ type: 'function', id: 'a', function: { name: 'look_up', arguments: '' } }]
  };
  const reply = async end => {
    phone.reply = async () => ended({ ...half, stopped_eos: false, ...end });
    return sdk.run(ask({ load: { context: 1024 } }));
  };
  assert.equal((await reply({})).finish_reason, 'ended_early');
  const cut = await reply({ stopped_limit: 1 });
  assert.equal(cut.finish_reason, 'length');
  assert.throws(() => JSON.parse(cut.tool_calls[0].function.arguments));
  const whole = await reply({ stopped_eos: true });
  assert.equal(whole.finish_reason, 'tool_calls');
  assert.equal(whole.tool_calls[0].function.arguments, '');
});

const SEARCH = [{ type: 'function', function: { name: 'web_search' } }];
/** Stops a reply once it has written `words`, and gives back what was shown and what came of it. */
async function stoppedAfter(model, words) {
  // Loaded first: an engine may say hello to itself before the first real message.
  await sdk.load({ type: 'chat', model });
  const stop = new AbortController();
  const shown = [];
  const sending = async say => {
    for (const word of words) await say(word);
    stop.abort();
    await tick();
  };
  phone.reply = async on => {
    let content = '';
    await sending(async word => {
      content += word;
      on({ token: word, content, accumulated_text: content });
    });
    return ended({ content, text: content, stopped_eos: false, interrupted: true });
  };
  phone.writes = ({ say }) => sending(say);
  const input = { messages: [{ role: 'user', content: 'Hi' }], tools: SEARCH };
  const result = await sdk.run(
    { type: 'chat', model, input },
    { signal: stop.signal, onToken: word => shown.push(word) }
  );
  return { shown: shown.join(''), ...result };
}

for (const [name, model] of [
  ['llama.cpp', undefined],
  ['LiteRT', '/models/gemma-4-E2B-it.litertlm']
]) {
  test(`${name}: words still held when the reply is stopped are shown, half a call is not, and it never runs`, async () => {
    phone.litert = liteRt();
    const words = await stoppedAfter(model ?? ask().model, ['Write it as ', '{"na']);
    assert.deepEqual(
      [words.shown, words.text, words.finish_reason],
      ['Write it as {"na', 'Write it as {"na', 'stopped']
    );
    const half = await stoppedAfter(model ?? ask().model, ['Sure. ', '{"name": "web_search", ', '"argum']);
    assert.deepEqual([half.shown.trim(), half.text.trim(), half.tool_calls], ['Sure.', 'Sure.', undefined]);
    await sdk.unload('chat');
  });
}

// LiteRT: the same calls, another engine. Only the native module is faked: it holds one engine and one conversation.
const GEMMA = '/models/gemma-4-E2B-it.litertlm';
const PIXEL10 = { os: 'android', socModel: 'Tensor G5', socManufacturer: 'Google', totalMemoryBytes: 12 * GB };
const emit = (event, body) => {
  for (const on of [...phone.listening]) if (on.event === event) on.listener(body);
};
/** A native LiteRT that writes `phone.writes` and remembers what it was given. */
function liteRt(extra = {}) {
  let loaded = false;
  let stop;
  let answer;
  return {
    loadModel: async (path, backend, vision, audio, context) => {
      phone.calls.push(['lrt load', { path, backend, vision, audio, context }]);
      await phone.liteRtLoading?.();
      loaded = true;
      return { backend: phone.liteRtLands ?? backend, maxNumTokens: phone.room ?? context, vision, audio };
    },
    resetConversation: async (system, temperature, topK, topP, tools, history, repeatPenalty) => {
      assert.ok(loaded, 'a conversation needs a model');
      const turns = history ? JSON.parse(history) : [];
      phone.calls.push(['reset', { system, temperature, topK, topP, tools, history: turns, repeatPenalty }]);
      return phone.reads?.({ system, tools, turns });
    },
    useSideConversation: async on => {
      phone.calls.push(['side', on]);
      return true;
    },
    sendMessageWithMedia: async (text, images, audio) => {
      assert.ok(!stop, 'two replies at once');
      phone.calls.push(['send', { text, images, audio }]);
      let stopped = false;
      stop = () => (stopped = true);
      const call = async (name, args) => {
        const result = new Promise(resolve => (answer = resolve));
        emit('litert_tool_call', JSON.stringify({ id: '7', name, arguments: args }));
        return result;
      };
      try {
        const end = await (phone.writes ?? (async () => emit('litert_token', 'Paris')))({
          say: async word => {
            await tick();
            if (!stopped) emit('litert_token', word);
          },
          think: word => emit('litert_thinking', word),
          call,
          stopped: () => stopped
        });
        await tick();
        emit('litert_complete', stopped ? '' : JSON.stringify(end ?? { contextTokens: 20, decodeTokenCount: 1 }));
      } catch (error) {
        emit('litert_error', error.message);
        throw error;
      } finally {
        stop = undefined;
      }
    },
    respondToToolCall: (_id, result) => answer(result),
    stopGeneration: async () => {
      stop?.();
      answer?.('');
    },
    unloadModel: async () => {
      assert.ok(!stop, 'the engine was freed under a running reply');
      phone.calls.push(['lrt unload']);
      loaded = false;
    },
    getNpuSupport: async () => phone.npu ?? { supported: false, soc: 'SM8750' },
    ...extra
  };
}
const talk = (messages, extra = {}) => ({ type: 'chat', model: GEMMA, input: { messages }, session: 'a', ...extra });
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });

test('a .litertlm file runs on LiteRT, through the same call', async () => {
  phone.litert = liteRt();
  phone.writes = async ({ think, say }) => {
    think('Hm');
    await say('Pa');
    await say('ris');
    return {
      contextTokens: 31,
      decodeTokenCount: 2,
      prefillTokenCount: 9,
      decodeTokensPerSecond: 25,
      prefillTokensPerSecond: 300,
      ttft: 0.4
    };
  };
  const words = [];
  const thoughts = [];
  const result = await sdk.run(
    talk([{ role: 'system', content: 'Be brief.' }, user('Capital?')], { params: { thinking: true } }),
    {
      onToken: t => words.push(t),
      onReasoning: t => thoughts.push(t)
    }
  );
  assert.equal(result.text, 'Paris');
  assert.equal(result.reasoning, 'Hm');
  assert.deepEqual([words.at(-2), words.at(-1), thoughts.at(-1)], ['Pa', 'ris', 'Hm']);
  assert.equal(result.finish_reason, 'stop');
  assert.equal(result.ran_on.runtime, 'litert-lm');
  assert.equal(result.ran_on.device, 'opencl', 'the fastest chip LiteRT has here');
  assert.deepEqual(result.usage, { prompt_tokens: 9, completion_tokens: 2, context_tokens: 31 });
  assert.equal(result.timings.tokens_per_second, 25);
  assert.equal(result.timings.first_token_ms, 400, "the engine's own first word, not the app's clock");
  assert.equal(did('reset').at(-1)[1].system, '<|think|>\nBe brief.');
  assert.equal(did('load').length, 0, 'llama.cpp stays out of it');
});

test('a chat goes on from what LiteRT holds, and is read again when it changed', async () => {
  phone.litert = liteRt();
  await sdk.run(talk([user('One')]));
  const resets = did('reset').length;
  await sdk.run(talk([user('One'), assistant('Paris'), user('Two')]));
  assert.equal(did('reset').length, resets, 'nothing is read twice');
  await sdk.run(talk([user('Edited'), assistant('Paris'), user('Two')]));
  assert.deepEqual(did('reset').at(-1)[1].history, [user('Edited'), assistant('Paris')]);
  await sdk.run(talk([user('Other chat')], { session: 'b' }));
  assert.deepEqual(did('reset').at(-1)[1].history, []);
  await sdk.run(talk([user('Edited'), assistant('Paris'), user('Two'), assistant('Paris'), user('Three')]));
  assert.equal(did('reset').at(-1)[1].history.length, 4, 'going back reads the whole chat');
  await sdk.run(talk([user('Edited'), assistant('Paris'), user('Four')], { params: { temperature: 0 } }));
  assert.deepEqual([did('reset').at(-1)[1].temperature, did('reset').at(-1)[1].repeatPenalty], [0, 1]);
  const firm = { params: { temperature: 0, repeat_penalty: 1.1 } };
  await sdk.run(talk([user('Edited'), assistant('Paris'), user('Four'), assistant('Paris'), user('Five')], firm));
  assert.equal(did('reset').at(-1)[1].repeatPenalty, 1.1, 'a changed repeat penalty counts from the next message');
});

test('history always takes turns, whatever was kept of it', async () => {
  phone.litert = liteRt();
  await sdk.run(talk([assistant('Hello!'), user('One'), user('Two'), assistant('Paris'), user('Three'), user('Four')]));
  assert.deepEqual(
    did('reset')
      .at(-1)[1]
      .history.map(turn => turn.role),
    ['user', 'assistant', 'user', 'assistant']
  );
  assert.equal(did('send').at(-1)[1].text, 'Three\n\nFour');
});

test('stopping LiteRT gives back the words so far, and the next reply waits for it to let go', async () => {
  phone.litert = liteRt();
  phone.writes = async ({ say, stopped }) => {
    while (!stopped()) await say('la ');
    await tick();
  };
  const stop = new AbortController();
  let heard = 0;
  const first = await sdk.run(talk([user('Sing')]), {
    signal: stop.signal,
    onToken: () => {
      heard += 1;
      if (heard === 3) stop.abort();
    }
  });
  assert.equal(first.finish_reason, 'stopped');
  assert.equal(first.text, 'la la la ');
  phone.writes = undefined;
  assert.equal((await sdk.run(talk([user('Again')]))).text, 'Paris');
  const { finish_reason, text } = await (async () => {
    phone.writes = async ({ say, stopped }) => {
      while (!stopped()) await say('x');
    };
    return sdk.run(talk([user('Long')], { params: { max_tokens: 4 } }));
  })();
  assert.deepEqual([finish_reason, text], ['length', 'xxxx']);
});

test('LiteRT waits for a tool and goes on; with nobody to answer, the reply ends with the call', async () => {
  phone.litert = liteRt();
  phone.writes = async ({ call, say }) => {
    await say(`It is ${await call('weather', { city: 'Pune' })}.`);
  };
  const tools = [{ type: 'function', function: { name: 'weather' } }];
  const ask = { type: 'chat', model: GEMMA, input: { messages: [user('Weather?')], tools }, session: 'a' };
  const asked = [];
  const result = await sdk.run(ask, {
    onToolCall: async call => {
      asked.push(call.function);
      return '31 degrees';
    }
  });
  assert.deepEqual(asked, [{ name: 'weather', arguments: '{"city":"Pune"}' }]);
  assert.equal(result.text, 'It is 31 degrees.');
  const left = await sdk.run(ask);
  assert.equal(left.finish_reason, 'tool_calls');
  assert.equal(left.tool_calls[0].function.name, 'weather');
});

const CALCULATOR = [{ type: 'function', function: { name: 'calculator', description: 'Work out a sum' } }];
const sum = { messages: [user('Use the calculator: 91827 times 6453')], tools: CALCULATOR };
const QWEN = '/models/Qwen3.5-0.8B-VL_int8.litertlm';
/** A chat format with no place for tools, like the one in Qwen 3.5 0.8B for LiteRT. */
const withoutTools = ({ system, turns }) =>
  [{ role: 'system', content: system }, ...turns]
    .map(t => `<|im_start|>${t.role}\n${t.content.trim()}<|im_end|>\n`)
    .join('');

test('a model whose chat format leaves the tools out gets them as words, and its call is read', async () => {
  phone.litert = liteRt();
  phone.reads = withoutTools;
  phone.writes = async ({ say }) => {
    await say(
      did('reset').at(-1)[1].system.includes('"name":"calculator"')
        ? '<tool_call>\n<function=calculator>\n<parameter=expression>\n91827 * 6453\n</parameter>\n</function>\n</tool_call>'
        : '592 million'
    );
  };
  const messages = [
    { role: 'system', content: 'Use the calculator for sums.' },
    user('Is there a calculator?'),
    { role: 'assistant', content: 'Yes, a calculator.' },
    ...sum.messages
  ];
  const first = await sdk.run({ type: 'chat', model: QWEN, input: { messages, tools: CALCULATOR }, session: 'a' });
  assert.equal(first.finish_reason, 'tool_calls');
  assert.equal(first.text, '');
  assert.deepEqual(first.tool_calls[0].function, { name: 'calculator', arguments: '{"expression":"91827 * 6453"}' });
  const { system } = did('reset').at(-1)[1];
  assert.ok(
    system.startsWith('# Tools') && system.endsWith('\n\nUse the calculator for sums.'),
    'the tools come first'
  );
  assert.match(system, /<function=example_function_name>/, 'a call is asked for the way the model was trained on');
  const offered = did('reset').filter(([, { tools }]) => tools).length;
  const thinking = { type: 'chat', model: QWEN, input: sum, params: { thinking: true } };
  assert.equal((await sdk.run(thinking)).finish_reason, 'tool_calls');
  assert.equal(did('reset').filter(([, { tools }]) => tools).length, offered, 'it is found out once for a model');
  assert.ok(did('reset').at(-1)[1].system.startsWith('<|think|>\n# Tools'), 'the thinking mark stays in front');
});

test('a LiteRT model is asked with the result of its call, and keeps the question and the call before it', async () => {
  phone.litert = liteRt();
  await sdk.run({ type: 'chat', model: QWEN, input: { messages: TOOL_TURNS.slice(0, 3), tools: CALCULATOR } });
  assert.deepEqual(did('reset').at(-1)[1].history, AS_WORDS.slice(0, 2));
  assert.equal(did('send').at(-1)[1].text, '[Tool Result: weather]\n31 C\n[End Tool Result]');
});

test('a model whose chat format has the tools, or does not say, is handed them as before', async () => {
  for (const reads of [({ system, tools }) => `${tools}${system}`, () => null, () => undefined]) {
    phone.litert = liteRt();
    phone.reads = reads;
    await sdk.run({ type: 'chat', model: GEMMA, input: sum });
    const { system, tools } = did('reset').at(-1)[1];
    assert.deepEqual([system, JSON.parse(tools)], ['', CALCULATOR]);
  }
});

test('a broken tool call is answered in words instead', async () => {
  phone.litert = liteRt();
  phone.writes = async ({ say }) => {
    if (did('reset').at(-1)[1].tools) throw new Error('Status Code: 3. Failed to parse tool calls');
    await say('In words');
  };
  const input = { messages: [user('Hi')], tools: [{ type: 'function', function: { name: 'x' } }] };
  assert.equal((await sdk.run({ type: 'chat', model: GEMMA, input })).text, 'In words');
  const write = phone.writes;
  phone.writes = async native => {
    native.think('I should look that up.');
    return write(native);
  };
  assert.equal((await sdk.run({ type: 'chat', model: GEMMA, input })).text, 'In words', 'after it began to think too');
});

test('a chat LiteRT has no room for says so, before and after it starts writing', async () => {
  phone.litert = liteRt();
  phone.room = 2048;
  assert.equal((await sdk.load({ type: 'chat', model: GEMMA, load: { context: 8192 } })).context, 2048);
  phone.writes = async ({ say }) => {
    await say('Once');
    return { contextTokens: 2047, decodeTokenCount: 1 };
  };
  assert.equal((await sdk.run(talk([user('Story')]))).finish_reason, 'context_full');
  phone.writes = async () => {
    throw new Error('Input token ids are too long. Exceeding the maximum number of tokens allowed');
  };
  await assert.rejects(sdk.run(talk([user('Long')])), { code: 'context_full', status: 413 });
});

test('a GPU that gave way to the CPU is said, and the model is not loaded twice', async () => {
  phone.litert = liteRt();
  phone.liteRtLands = 'cpu';
  const { ran_on } = await sdk.load({ type: 'chat', model: GEMMA, devices: ['opencl', 'cpu'] });
  assert.equal(ran_on.device, 'cpu');
  assert.deepEqual(ran_on.fallback_from, [
    { runtime: 'litert-lm', device: 'opencl', reason: 'The model did not load on opencl.' }
  ]);
  assert.equal(did('lrt load').length, 1);
});

test('too little memory is said as that, and no other chip is tried', async () => {
  phone.litert = liteRt();
  phone.liteRtLoading = async () => {
    throw Object.assign(new Error('Not enough free memory.'), { code: 'LITERT_LOW_MEMORY' });
  };
  await assert.rejects(sdk.run(talk([user('Hi')])), { code: 'out_of_memory' });
  assert.equal(did('lrt load').length, 1);
});

test('a file made for the Tensor NPU runs there or not at all, and another file never does', async () => {
  phone.identity = PIXEL10;
  phone.devices = [CPU];
  phone.litert = liteRt();
  const G5 = '/models/gemma-4-E2B-it_Google_Tensor_G5.litertlm';
  phone.npu = { supported: true, soc: 'Tensor G5' };
  assert.equal((await sdk.load({ type: 'chat', model: G5 })).ran_on.device, 'tensor-tpu');
  assert.equal(did('lrt load').at(-1)[1].backend, 'npu');
  assert.notEqual((await sdk.load({ type: 'chat', model: GEMMA })).ran_on.device, 'tensor-tpu');
  await assert.rejects(
    sdk.load({ type: 'chat', model: G5.replace('G5', 'G6') }),
    /only on an NPU this phone can't use/
  );
});

test('an NPU with an old driver names the update that brings it', async () => {
  phone.identity = PIXEL10;
  phone.litert = liteRt();
  phone.npu = { supported: false, soc: 'Tensor G5', reason: 'npu_driver_too_old', driver: '0.14.0' };
  await assert.rejects(
    sdk.load({ type: 'chat', model: '/models/gemma-4-E2B-it_Google_Tensor_G5.litertlm' }),
    /0\.14\.0, needs 0\.18.*system update/
  );
});

test('changing engine frees the first model before the second loads', async () => {
  phone.litert = liteRt();
  await sdk.run(ask());
  await sdk.run(talk([user('Hi')]));
  await sdk.run(ask());
  const order = phone.calls.map(([name]) => name).filter(name => /load|release/.test(name));
  assert.deepEqual(order, ['load', 'release', 'lrt load', 'lrt unload', 'load']);
});

test('a question beside a chat leaves the chat to be read again, or parked on the NPU that keeps two', async () => {
  phone.litert = liteRt();
  await sdk.run(talk([user('One')]));
  await sdk.run(talk([user('Title?')], { session: undefined }));
  await sdk.run(talk([user('One'), assistant('Paris'), user('Two')]));
  assert.equal(did('reset').at(-1)[1].history.length, 2);
  assert.equal(did('side').length, 0);

  phone.identity = { ...PIXEL10, socModel: 'Tensor G6' };
  phone.npu = { supported: true, soc: 'Tensor G6' };
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
  const G6 = { model: '/models/gemma-4-E2B-it_Google_Tensor_G6.litertlm' };
  await sdk.run(talk([user('One')], G6));
  await sdk.run(talk([user('Title?')], { ...G6, session: undefined }));
  const resets = did('reset').length;
  await sdk.run(talk([user('One'), assistant('Paris'), user('Two')], G6));
  assert.equal(did('reset').length, resets, 'the chat went on as if nothing came between');
  assert.deepEqual(
    did('side').map(([, on]) => on),
    [true, false]
  );
});

test('pictures reach LiteRT as files, when the model was loaded to read them', async () => {
  phone.litert = liteRt();
  const look = url =>
    talk([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What?' },
          { type: 'image_url', image_url: { url } }
        ]
      }
    ]);
  await assert.rejects(sdk.run(look('/p.jpg')), /loaded without pictures/);
  await sdk.load({ type: 'chat', model: GEMMA, load: { vision: true } });
  await sdk.run(look('/p.jpg'));
  assert.deepEqual(did('send').at(-1)[1].images, ['/p.jpg']);
  await assert.rejects(sdk.run(look('data:image/png;base64,AA')), /Send a file path/);
});

test('an app without LiteRT says so for its files', async () => {
  await assert.rejects(sdk.run(talk([user('Hi')])), { status: 422 });
});

test('an MLX folder runs on MLX on an iPhone, and not on Android', async () => {
  const MLX = '/models/qwen3-4bit/model.safetensors';
  phone.litert = liteRt({ supportedMLXTypes: async types => types.filter(type => type === 'qwen3') });
  await assert.rejects(sdk.load({ type: 'chat', model: MLX }), { status: 422 });
  phone.identity = { os: 'ios', machine: 'iPhone18,2', totalMemoryBytes: 12 * GB };
  phone.devices = [CPU];
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
  const { ran_on } = await sdk.run(talk([user('Hi')], { model: MLX }));
  assert.deepEqual([ran_on.runtime, ran_on.device], ['mlx', 'metal']);
  assert.deepEqual(await sdk.supportedMlxTypes(['qwen3', 'other']), ['qwen3']);
  phone.liteRtLoading = async () => {
    throw Object.assign(new Error('Not enough free memory.'), { code: 'MLX_LOW_MEMORY' });
  };
  await assert.rejects(sdk.load({ type: 'chat', model: MLX, load: { context: 2048 } }), { code: 'out_of_memory' });
});
