// The fake engine program (see fake-engines.mjs): Lemonade's own routes and rules, with no model behind them.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { png } from './png.mjs';

const [dir, ...argv] = process.argv.slice(2);
const { chips, refuse, calls, takes, hears, draws } = JSON.parse(fs.readFileSync(path.join(dir, 'fake.json'), 'utf8'));
const port = Number(argv[argv.indexOf('--port') + 1]);
// Which other engines are installed: looked up once and kept, until a hang-up signal, as Lemonade does.
const installed = () => JSON.parse(fs.readFileSync(path.join(dir, 'fake.json'), 'utf8')).others ?? {};
let others = installed();
process.on('SIGHUP', () => setTimeout(() => (others = installed()), 300));
const models = new Map();
const loaded = new Map();

const bare = name => name.replace(/^user\./, '');
/** A flag Lemonade keeps for itself, named in a caller's own flags. */
const RESERVED = /(^| )(-m|--mmproj|-md|--model-draft|--spec-draft-model|--port|--device|--jinja|--metrics)( |$)/;

/** stable-diffusion.cpp's jobs. */
const jobs = new Map();
/** The chip the picture model in memory is on. */
const drawing = () => [...loaded.values()].find(({ recipe }) => recipe === 'sd-cpp').recipe_options['sd-cpp_backend'];

const failedToLoad = { error: { message: 'llama-server failed to start', type: 'model_load_error' } };

const routes = {
  'GET /api/v1/health': () => ({ status: 'ok', all_models_loaded: [...loaded.values()] }),
  'GET /api/v1/models': () => ({ data: [...models.values()] }),
  'GET /internal/config': () => JSON.parse(fs.readFileSync(path.join(argv.at(-1), 'config.json'), 'utf8')),
  'GET /api/v1/system-info': () => ({
    recipes: {
      llamacpp: {
        default_backend: chips[0],
        backends: Object.fromEntries(chips.map(chip => [chip, { state: 'installed', devices: [chip] }]))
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
      ...others
    }
  }),
  'GET /props': () => ({
    default_generation_settings: { n_ctx: [...loaded.values()].at(-1)?.recipe_options.ctx_size },
    total_slots: 1,
    modalities: { vision: false },
    media_marker: '<__media__>',
    chat_template: '{{ messages }}'
  }),
  'POST /api/v1/pull': ({ model_name, checkpoint, checkpoints = { main: checkpoint }, recipe, labels = [] }) => {
    const id = bare(model_name);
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
    if (RESERVED.test(flags)) return [500, failedToLoad];
    const chip = options[`${model.recipe}_backend`] ?? chips[0];
    const no = refuse[chip];
    if (no && (no.when === undefined || flags.includes(no.when))) {
      console.log(no.log ?? no);
      return [500, failedToLoad];
    }
    console.log(`load_tensors: offloaded ${chip === 'cpu' ? 0 : 25}/25 layers to GPU`);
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
    loaded.set(known.id, {
      model_name: known.id,
      recipe: known.recipe,
      recipe_options: { whispercpp_backend: chips[0] }
    });
    const text = heard.segments.map(segment => segment.text).join('\n');
    return response_format === 'verbose_json' ? { ...heard, text, language: 'english' } : { text };
  },
  // A chat model that hears: `{ writes }` is its answer, one for each recording it is asked about.
  'POST /api/v1/chat/completions': ({ model }) => {
    const { writes } = hears[path.basename(models.get(bare(model)).checkpoints.main)];
    return { choices: [{ message: { content: writes.length > 1 ? writes.shift() : writes[0] } }] };
  },
  'GET /sdcpp/v1/capabilities': () => ({}),
  'POST /sdcpp/v1/img_gen': body => {
    if (body.sample_params.sample_method === 'nonsense') return [400, { error: 'unknown sample method' }];
    const id = `job_${jobs.size}`;
    jobs.set(id, { looks: 0, body, does: draws[drawing()] });
    return [202, { id, poll_url: `/sdcpp/v1/jobs/${id}`, status: 'queued' }];
  },
  'POST /completion': body => ({ content: 'raw', asked: body }),
  'POST /apply-template': ({ messages }) => ({ prompt: `<|user|>${messages[0].content}<|assistant|>` }),
  'POST /v1/completions': ({ prompt }) => `data: ${JSON.stringify({ text: prompt })}\n\ndata: [DONE]\n\n`,
  // Not one of Lemonade's: the test makes an engine die, or Lemonade free a model itself.
  'POST /test/gone': ({ model, log }) => {
    console.log(log);
    loaded.delete(model);
    return {};
  },
  'POST /api/v1/unload': ({ model_name }) => {
    if (model_name) loaded.delete(bare(model_name));
    else loaded.clear();
    return { status: 'success' };
  },
  'POST /internal/pin': ({ model_name, pinned }) => {
    loaded.get(bare(model_name)).pinned = pinned;
    return { status: 'success' };
  }
};

/** A picture job, one look at a time: the words are read, a step is drawn, then it is decoded. */
function lookAt(id, cancel) {
  const job = jobs.get(id);
  if (cancel) job.stopped = true;
  if (job.stopped) return { id, status: 'cancelled', error: { code: 'cancelled', message: 'job cancelled by client' } };
  const total = job.body.sample_params.sample_steps;
  const look = job.does === 'stuck' ? Math.min(job.looks++, 1) : job.looks++;
  const busy = progress => ({ id, status: 'generating', progress: { completed: null, total: null, ...progress } });
  if (look === 0) return busy({ stage: 'conditioning' });
  if (look === 1)
    return {
      ...busy({ stage: 'sampling', completed: 1, total }),
      ...(job.body.preview ? { preview: { step: 1, total_steps: total, b64_json: 'bG9vaw==' } } : {})
    };
  if (look === 2) return busy({ stage: 'vae_decode' });
  if (job.does !== 'picture' && job.does !== 'blank')
    return { id, status: 'failed', error: { code: 'generation_failed', message: job.does } };
  const picture = png(job.does === 'blank').toString('base64');
  const images = Array.from({ length: job.body.batch_count }, (_, index) => ({ index, b64_json: picture }));
  return { id, status: 'completed', result: { images } };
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
    const { pathname } = new URL(req.url, 'http://localhost');
    const type = req.headers['content-type'] ?? '';
    const body = type.startsWith('multipart/')
      ? await readForm(bytes, type)
      : bytes.length
        ? JSON.parse(bytes)
        : undefined;
    fs.appendFileSync(calls, `${JSON.stringify({ path: pathname, body })}\n`);
    // An engine that dies in the middle of a reply.
    if (body?.messages?.[0]?.content === 'die half way') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half' } }] })}\n\n`);
      return void setTimeout(() => res.destroy(), 50);
    }
    const [, job, cancel] = /^\/sdcpp\/v1\/jobs\/(\w+)(\/cancel)?$/.exec(pathname) ?? [];
    if (job && jobs.get(job).does === 'dies') return void res.destroy();
    const answer = (job ? lookAt(job, cancel) : await routes[`${req.method} ${pathname}`]?.(body)) ?? [
      404,
      { error: 'not found' }
    ];
    if (typeof answer === 'string') return res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer);
    const [status, reply] = Array.isArray(answer) ? answer : [200, answer];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  })
  .listen(port, '127.0.0.1');
