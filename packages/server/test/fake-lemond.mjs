// The fake engine program (see fake-engines.mjs): Lemonade's own routes and rules, with no model behind them.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { png } from './png.mjs';
import './reports-off-check.cjs';

const [dir, ...argv] = process.argv.slice(2);
const { chips, blocked, refuse, calls, takes, hears, draws, speaks, chats } = JSON.parse(
  fs.readFileSync(path.join(dir, 'fake.json'), 'utf8')
);
const port = Number(argv[argv.indexOf('--port') + 1]);
// Which other engines are installed: looked up once and kept, until a hang-up signal, as Lemonade does.
const installed = () => JSON.parse(fs.readFileSync(path.join(dir, 'fake.json'), 'utf8')).others ?? {};
let others = installed();
process.on('SIGHUP', () => setTimeout(() => (others = installed()), 300));
const models = new Map();
// The models that come with the engines, as the server lists them for Lemonade.
const listed = path.join(argv.at(-1), 'user_models.json');
if (fs.existsSync(listed))
  for (const [id, model] of Object.entries(JSON.parse(fs.readFileSync(listed, 'utf8'))))
    models.set(id, { checkpoints: { main: model.checkpoint }, ...model, id, downloaded: true, bundled: true });
const loaded = new Map();
/** How many bytes of sound came in under each name. */
const heard = new Map();
const dead = new Set();

/** Where llama-server says its model's file is, and its own name for the model. */
const MODEL_PATH = '/home/someone/models/chat.gguf';

/** Settings changed while it runs. */
let set = {};
/** Models of one kind it holds at once; a pinned one takes a place and never gives it up. */
const places = () => set.max_loaded_models ?? routes['GET /internal/config']().max_loaded_models;

/** The chip llama.cpp is set to, where Lemonade loads a model nobody named a chip for. */
const chosen = () => routes['GET /internal/config']().llamacpp?.backend ?? chips[0];

const bare = name => name.replace(/^user\./, '');
/** A flag Lemonade keeps for itself, named in a caller's own flags. */
const RESERVED = /(^| )(-m|--mmproj|-md|--model-draft|--spec-draft-model|--port|--device|--jinja|--metrics)( |$)/;
const RESERVED_FOR_PICTURES = /(^| )(-m|--model|--diffusion-model|--llm|--t5xxl|--vae|--tae|-v|--listen-port)( |$)/;

/** stable-diffusion.cpp's jobs. */
const jobs = new Map();
/** How the picture engine ended, until Lemonade clears it away and writes it down. */
let died = 0;
/** The chip the picture model in memory is on. */
const drawing = () => [...loaded.values()].find(({ recipe }) => recipe === 'sd-cpp').recipe_options['sd-cpp_backend'];

const failedToLoad = { error: { message: 'llama-server failed to start', type: 'model_load_error' } };

/** The chips an extra engine was given a program for, in the settings the server wrote. */
const chipsGiven = recipe => {
  const set = JSON.parse(fs.readFileSync(path.join(argv.at(-1), 'config.json'), 'utf8'))[recipe] ?? {};
  const names = Object.keys(set).flatMap(key => (key.endsWith('_bin') ? [key.slice(0, -4)] : []));
  return names.length
    ? { [recipe]: { backends: Object.fromEntries(names.map(chip => [chip, { state: 'installed' }])) } }
    : {};
};

// The kinds of work Lemonade knows, and which of them it takes for an engine. It refuses the others.
const KINDS = ['chat', 'embeddings', 'reranking', 'classification', 'transcription', 'tts', 'image', 'video'];
const SERVES = {
  onnxruntime: ['classification', 'embeddings', 'reranking'],
  llamacpp: ['chat', 'embeddings', 'reranking', 'classification', 'tts'],
  whispercpp: ['transcription'],
  kokoro: ['tts'],
  executorch: ['tts'],
  'sd-cpp': ['image', 'video']
};
const routes = {
  'GET /api/v1/health': () => ({ status: 'ok', all_models_loaded: [...loaded.values()] }),
  'GET /api/v1/models': () => ({ data: [...models.values()] }),
  'GET /internal/config': () => {
    const config = JSON.parse(fs.readFileSync(path.join(argv.at(-1), 'config.json'), 'utf8'));
    for (const [key, value] of Object.entries(set))
      config[key] = typeof value === 'object' ? { ...config[key], ...value } : value;
    return config;
  },
  'GET /api/v1/system-info': () => ({
    recipes: {
      llamacpp: {
        default_backend: chips[0],
        backends: Object.fromEntries(
          chips.map(chip => [
            chip,
            blocked?.[chip]
              ? { state: 'action_required', message: blocked[chip], devices: [chip] }
              : { state: 'installed', devices: [chip] }
          ])
        )
      },
      ...(hears
        ? {
            whispercpp: {
              default_backend: chips[0],
              backends: Object.fromEntries(chips.map(chip => [chip, { state: 'installed', devices: [chip] }]))
            }
          }
        : {}),
      ...(draws
        ? {
            'sd-cpp': {
              default_backend: chips[0],
              backends: Object.fromEntries(chips.map(chip => [chip, { state: 'installed', devices: [chip] }]))
            }
          }
        : {}),
      ...(speaks
        ? {
            kokoro: {
              default_backend: Object.keys(speaks)[0],
              backends: Object.fromEntries(
                Object.keys(speaks).map(chip => [chip, { state: 'installed', devices: [chip] }])
              )
            }
          }
        : {}),
      ...chipsGiven('onnxruntime'),
      ...chipsGiven('litert'),
      ...others
    }
  }),
  'GET /props': () => ({
    default_generation_settings: { n_ctx: [...loaded.values()].at(-1)?.recipe_options.ctx_size },
    total_slots: 1,
    modalities: { vision: false },
    media_marker: '<__media__>',
    model_path: MODEL_PATH,
    chat_template: '{{ messages }}'
  }),
  'POST /api/v1/pull': ({ model_name, checkpoint, checkpoints = { main: checkpoint }, recipe, labels = [] }) => {
    const id = bare(model_name);
    const strange = labels.find(label => KINDS.includes(label) && SERVES[recipe] && !SERVES[recipe].includes(label));
    if (strange) return [400, { error: `Model '${model_name}': recipe '${recipe}' cannot serve '${strange}'.` }];
    if (Object.values(checkpoints).some(file => file.includes('unreadable')))
      return [500, { error: 'A file could not be read' }];
    const known = models.get(id);
    if (known && JSON.stringify(known.checkpoints) !== JSON.stringify(checkpoints))
      return [500, { error: `Model '${model_name}' is already registered with different model metadata` }];
    models.set(id, { id, recipe, labels: ['custom', ...labels], checkpoints, downloaded: true });
    return { status: 'success' };
  },
  'POST /api/v1/delete': ({ model_name }) =>
    models.delete(bare(model_name)) ? { status: 'success' } : [404, { error: 'Model not found' }],
  'POST /api/v1/load': async ({ model_name, ...options }) => {
    await new Promise(resolve => setTimeout(resolve, takes));
    const model = models.get(bare(model_name));
    const flags = options.llamacpp_args ?? options.sdcpp_args ?? '';
    if ((options.sdcpp_args ? RESERVED_FOR_PICTURES : RESERVED).test(flags)) return [500, failedToLoad];
    const chip = options[`${model.recipe}_backend`] ?? chips[0];
    if (blocked?.[chip]) return [500, { error: { message: blocked[chip] } }];
    // On a Mac there is no program for the processor, and the Metal one can be told to use no graphics chip.
    if (chips[0] === 'metal' && ['llamacpp', 'whispercpp'].includes(model.recipe) && !chips.includes(chip))
      return [500, { error: { message: `${chip} is not installed` } }];
    const off = options.llamacpp_device === 'none' || /(^| )-ng( |$)/.test(options.whispercpp_args ?? '');
    const no = refuse[chip];
    if (no && flags.includes(no.when ?? '') && model.id.endsWith(no.model ?? '')) {
      console.log(no.log ?? no);
      return [500, failedToLoad];
    }
    const others = [...loaded.values()].filter(one => one.recipe === model.recipe && one.model_name !== model.id);
    if (others.length >= places()) {
      const oldest = others.find(one => !one.pinned);
      if (!oldest) return [409, { error: { message: 'All llm slots are pinned', type: 'slots_pinned' } }];
      loaded.delete(oldest.model_name);
    }
    console.log(`load_tensors: offloaded ${chip === 'cpu' || off ? 0 : 25}/25 layers to GPU`);
    loaded.set(model.id, {
      model_name: model.id,
      recipe: model.recipe,
      backend_url: `http://127.0.0.1:${port}/v1`,
      recipe_options: { ...options, [`${model.recipe}_backend`]: chip }
    });
    return { status: 'success' };
  },
  // Whisper: what each model file hears, as whisper-server words it, or `{ slow: ms }` for one that takes its time.
  'POST /api/v1/audio/transcriptions': async ({ model, response_format }) => {
    const known = models.get(bare(model));
    const heard = hears[path.basename(known.checkpoints.main)];
    if (heard.slow) await new Promise(resolve => setTimeout(resolve, heard.slow));
    if (dead.has(known.id)) return [500, { error: { message: 'whisper-server process has terminated' } }];
    if (!loaded.has(known.id))
      loaded.set(known.id, {
        model_name: known.id,
        recipe: known.recipe,
        recipe_options: { whispercpp_backend: chips[0] }
      });
    const text = heard.segments.map(segment => segment.text).join('\n');
    return response_format === 'verbose_json' ? { ...heard, text, language: 'english' } : { text };
  },
  // A chat model that hears: `{ writes }` is its answer, one for each recording it is asked about.
  // One that `chats` answers its questions, `after` so many ms each, or `fails` with those words.
  'POST /api/v1/chat/completions': async ({ model, messages }) => {
    const known = models.get(bare(model));
    const chat = chats?.[path.basename(known.checkpoints.main)];
    if (chat) {
      if (chat.fails) return [500, { error: { message: chat.fails } }];
      await new Promise(resolve => setTimeout(resolve, chat.after ?? 0));
      const [recipe_options, device] =
        known.recipe === 'mlx' ? [{ mlx_backend: 'metal' }, 'metal'] : [{ llamacpp_backend: chosen() }, chosen()];
      if (blocked?.[device]) return [500, { error: { message: blocked[device] } }];
      if (!loaded.has(known.id))
        loaded.set(known.id, { model_name: known.id, recipe: known.recipe, recipe_options, device });
      const asked = messages.at(-1).content;
      const answer = /France/.test(asked)
        ? 'Paris'
        : /17 times/.test(asked)
          ? '391'
          : /planet/.test(asked)
            ? 'Jupiter'
            : 'Hi.';
      const content = chat.wrong ? 'I do not know' : answer;
      return { model: known.id, choices: [{ message: { content } }], usage: { completion_tokens: 3 } };
    }
    const { writes } = hears[path.basename(models.get(bare(model)).checkpoints.main)];
    return { choices: [{ message: { content: writes.length > 1 ? writes.shift() : writes[0] } }] };
  },
  // A voice: one sample for each character it reads, so a test can count what was spoken.
  'POST /api/v1/audio/speech': ({ model, input }) => {
    const known = models.get(bare(model));
    if (!loaded.has(known.id)) {
      const recipe_options = { kokoro_backend: Object.keys(speaks)[0] };
      loaded.set(known.id, { model_name: known.id, recipe: known.recipe, recipe_options });
    }
    const does = speaks[loaded.get(known.id).recipe_options.kokoro_backend];
    if (does !== 'voice' && does !== 'silence') return [500, { error: { message: does } }];
    const wav = Buffer.alloc(44 + 2 * input.length, does === 'voice' ? 1 : 0);
    wav.write('RIFF', 0);
    wav.write('WAVEfmt ', 8);
    [16, 0x10001, 24_000, 48_000, 0x100002].forEach((value, i) => wav.writeUInt32LE(value, 16 + 4 * i));
    wav.write('data', 36);
    wav.writeUInt32LE(2 * input.length, 40);
    return wav;
  },
  // A page reader: the picture's bytes are its words, and each word is a piece of the page.
  'POST /read': words => {
    if (words === 'not a picture') return [400, { error: 'this is not a PNG, JPEG or BMP picture' }];
    const bounds = { x: 1, y: 2, width: 30, height: 10 };
    const blocks = words.split(' ').map(text => ({ text, confidence: 0.9, bounds }));
    return { width: 640, height: 480, text: words, blocks };
  },
  // Speech features: one row for each 80 ms, that says how much was heard under this name so far.
  'POST /hear': ({ bytes, stream }) => {
    const before = heard.get(stream) ?? 0;
    if (stream) heard.set(stream, before + bytes);
    return { embeddings: Array.from({ length: bytes / 2560 }, (_, i) => [before + (i + 1) * 2560]) };
  },
  // A model that writes a text again: "a mistake" is the only one it knows.
  'POST /rewrite': ({ text }) =>
    text.length > 200
      ? [400, { error: 'send at most 128 tokens at a time: a sentence' }]
      : {
          text: text.replace('a mistake', 'no mistake'),
          finish_reason: 'stop',
          prompt_tokens: 3,
          completion_tokens: 2
        },
  // An ONNX voice: one sample for each number it reads. Piper calls them `input`, Kokoro `input_ids`.
  'POST /run': ({ input_ids, input = input_ids }) => {
    if (input.values.includes(99)) return [400, { error: 'the model did not run' }];
    const header = Buffer.from(
      JSON.stringify({ tensors: [{ name: 'output', type: 'float32', dims: [1, 1, 1, input.values.length] }] })
    );
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length);
    const numbers = Buffer.alloc(4 * input.values.length);
    input.values.forEach((_, i) => numbers.writeFloatLE(i % 2 ? -2 : 0.5, 4 * i));
    return Buffer.concat([length, header, numbers]);
  },
  // Search: a vector that says which text it is for, from the chip the model was loaded on.
  'POST /api/v1/embeddings': async ({ model, input }) => {
    // One that came with the engines is loaded by the service itself, on its first use.
    if (models.get(bare(model))?.bundled) await routes['POST /api/v1/load']({ model_name: model });
    if (!loaded.has(bare(model))) return [500, { error: { message: `${model} was not loaded` } }];
    return { object: 'list', data: [input].flat().map((text, index) => ({ index, embedding: [text.length] })) };
  },
  'GET /sdcpp/v1/capabilities': () => ({}),
  'POST /sdcpp/v1/img_gen': body => {
    if (body.sample_params.sample_method === 'nonsense') return [400, { error: 'unknown sample method' }];
    const id = `job_${jobs.size}`;
    jobs.set(id, { looks: 0, body, does: draws[drawing()] });
    return [202, { id, poll_url: `/sdcpp/v1/jobs/${id}`, status: 'queued' }];
  },
  'POST /sdcpp/v1/vid_gen': body => {
    const id = `job_${jobs.size}`;
    jobs.set(id, { looks: 0, body, clip: true, does: draws[drawing()] });
    return [202, { id, poll_url: `/sdcpp/v1/jobs/${id}`, status: 'queued' }];
  },
  ...Object.fromEntries(
    ['/v1/messages', '/v1/responses', '/v1/messages/count_tokens'].map(route => [
      `POST ${route}`,
      () => ({ model: MODEL_PATH })
    ])
  ),
  'GET /slots': (_body, query) => ({ query: `?${query}` }),
  'POST /lora-adapters': body => ({ got: body }),
  'POST /completion': body => ({ content: 'raw', asked: body }),
  'POST /apply-template': ({ messages }) => ({ prompt: `<|user|>${messages[0].content}<|assistant|>` }),
  // A model that picks a letter: the second one, with words and spaced letters listed too. `unsure` picks none.
  'POST /api/v1/completions': ({ model, prompt }) => {
    const known = models.get(bare(model));
    loaded.set(known.id, {
      model_name: known.id,
      recipe: known.recipe,
      backend_url: `http://127.0.0.1:${port}/v1`,
      recipe_options: { llamacpp_backend: chips[0] }
    });
    const top_probs = [
      { token: 'B', prob: 0.6 },
      { token: 'AB', prob: 0.1 },
      { token: 'A', prob: 0.2 },
      { token: ' B', prob: 0.01 },
      { token: ' A', prob: 0.02 }
    ];
    return {
      choices: [{ text: 'B', logprobs: { content: [{ top_probs: prompt.includes('unsure') ? [] : top_probs }] } }]
    };
  },
  'POST /v1/completions': ({ prompt }) => `data: ${JSON.stringify({ text: prompt })}\n\ndata: [DONE]\n\n`,
  // Not one of Lemonade's: the test makes an engine die, or Lemonade free a model itself. One that `stays` dead answers
  // nothing more.
  'POST /test/gone': ({ model, log, stays }) => {
    console.log(log);
    loaded.delete(model);
    if (stays) dead.add(model);
    return {};
  },
  'POST /api/v1/unload': ({ model_name }) => {
    if (died) console.log(`sd-server (PID 1) had exited with code ${died}`);
    died = 0;
    if (model_name) loaded.delete(bare(model_name));
    else loaded.clear();
    return { status: 'success' };
  },
  'POST /internal/set': changes => {
    set = { ...set, ...changes };
    return { status: 'success' };
  },
  'POST /internal/pin': ({ model_name, pinned }) => {
    const one = loaded.get(bare(model_name));
    if (!one) return [404, { error: 'Model not loaded' }];
    one.pinned = pinned;
    return { status: 'success' };
  }
};

/** A picture job, one look at a time: the words are read, a step is drawn, then it is decoded. */
function lookAt(id, cancel) {
  const job = jobs.get(id);
  if (cancel) job.stopped = true;
  if (job.stopped) return { id, status: 'cancelled', error: { code: 'cancelled', message: 'job cancelled by client' } };
  const second = job.body.hires?.steps;
  const total = job.body.sample_params.sample_steps;
  const look = job.does === 'stuck' ? Math.min(job.looks++, 1) : job.looks++;
  const busy = progress => ({ id, status: 'generating', progress: { completed: null, total: null, ...progress } });
  if (look === 0) return busy({ stage: 'conditioning' });
  if (look === 1)
    return {
      ...busy({ stage: 'sampling', completed: 1, total: second ?? total, pass: second ? 2 : 1 }),
      ...(job.body.preview ? { preview: { step: 1, total_steps: total, b64_json: 'bG9vaw==' } } : {})
    };
  if (look === 2) return busy({ stage: 'vae_decode' });
  if (job.does !== 'picture' && job.does !== 'blank')
    return { id, status: 'failed', error: { code: 'generation_failed', message: job.does } };
  if (job.clip)
    return { id, status: 'completed', result: { mime_type: 'video/x-msvideo', b64_json: btoa('RIFF a clip') } };
  const picture = png(job.does === 'blank').toString('base64');
  const images = Array.from({ length: job.body.batch_count }, (_, index) => ({ index, b64_json: picture }));
  return { id, status: 'completed', result: { images } };
}

/** Raw tensors, as the ONNX engine reads them: the header's length, the header, then the numbers. */
function readTensors(bytes) {
  let at = 4 + bytes.readUInt32LE(0);
  const { tensors } = JSON.parse(bytes.toString('utf8', 4, at));
  const read = { int64: [8, 'readBigInt64LE'], float32: [4, 'readFloatLE'] };
  return Object.fromEntries(
    tensors.map(({ name, type, dims }) => {
      const [size, how] = read[type];
      const count = dims.reduce((all, side) => all * side, 1);
      const values = Array.from({ length: count }, (_, i) => Number(Number(bytes[how](at + i * size)).toFixed(3)));
      at += count * size;
      return [name, { type, dims, values }];
    })
  );
}

/** A form's fields, with its file as the first bytes of it. */
async function readForm(bytes, type) {
  const form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
  const file = form.get('file');
  const wav = Buffer.from(await file.arrayBuffer());
  return {
    ...Object.fromEntries(form),
    file: { name: file.name, bytes: wav.length, format: wav.toString('latin1', 0, 4) }
  };
}

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const type = req.headers['content-type'] ?? '';
    const body = type.startsWith('multipart/')
      ? await readForm(bytes, type)
      : type === 'application/octet-stream'
        ? pathname === '/read'
          ? bytes.toString('latin1')
          : pathname === '/hear'
            ? { bytes: bytes.length, stream: searchParams.get('stream') }
            : pathname === '/rewrite'
              ? JSON.parse(bytes)
              : readTensors(bytes)
        : bytes.length
          ? JSON.parse(bytes)
          : undefined;
    fs.appendFileSync(calls, `${JSON.stringify({ path: pathname, body })}\n`);
    // An engine that refuses in plain words, not JSON.
    if (body?.messages?.[0]?.content === 'refuse in words') return res.writeHead(500).end('The engine is busy.');
    if (body?.messages?.[0]?.content === 'send me elsewhere')
      return res.writeHead(302, { location: '/elsewhere' }).end();
    // An engine that dies in the middle of a reply.
    if (body?.messages?.[0]?.content === 'die half way') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // As llama-server: each frame names the model by its file's path.
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half' } }], model: '/disk/chat.gguf' })}\n\n`);
      return void setTimeout(() => res.destroy(), 50);
    }
    // A reply that never ends by itself.
    if (body?.messages?.[0]?.content === 'never stop') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return void res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Once' } }] })}\n\n`);
    }
    const [, job, cancel] = /^\/sdcpp\/v1\/jobs\/(\w+)(\/cancel)?$/.exec(pathname) ?? [];
    const ends = job && { dies: 134, killed: 137 }[jobs.get(job).does];
    if (ends) {
      died = ends;
      return void res.destroy();
    }
    const answer = (job ? lookAt(job, cancel) : await routes[`${req.method} ${pathname}`]?.(body, searchParams)) ?? [
      404,
      { error: 'not found' }
    ];
    if (typeof answer === 'string') return res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer);
    if (Buffer.isBuffer(answer)) return res.writeHead(200, { 'content-type': 'audio/wav' }).end(answer);
    const [status, reply] = Array.isArray(answer) ? answer : [200, answer];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  })
  // As Lemonade says it when another program took the port first.
  .on('error', error => {
    console.error(`failed to bind: ${error.message}`);
    process.exit(1);
  })
  .listen(port, '127.0.0.1');
