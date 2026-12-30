// The fake engine program (see fake-engines.mjs): Lemonade's own routes and rules, with no model behind them.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [dir, ...argv] = process.argv.slice(2);
const { chips, refuse, calls, takes } = JSON.parse(fs.readFileSync(path.join(dir, 'fake.json'), 'utf8'));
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

const failedToLoad = { error: { message: 'llama-server failed to start', type: 'model_load_error' } };

const routes = {
  'GET /api/v1/health': () => ({ status: 'ok', all_models_loaded: [...loaded.values()] }),
  'GET /api/v1/models': () => ({ data: [...models.values()] }),
  'GET /api/v1/system-info': () => ({
    recipes: {
      llamacpp: {
        default_backend: chips[0],
        backends: Object.fromEntries(chips.map(chip => [chip, { state: 'installed', devices: [chip] }]))
      },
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
    const flags = options.llamacpp_args ?? '';
    if (RESERVED.test(flags)) return [500, failedToLoad];
    const chip = options.llamacpp_backend ?? chips[0];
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
      recipe_options: { ...options, llamacpp_backend: chip }
    });
    return { status: 'success' };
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

http
  .createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { pathname } = new URL(req.url, 'http://localhost');
    const body = text ? JSON.parse(text) : undefined;
    fs.appendFileSync(calls, `${JSON.stringify({ path: pathname, body })}\n`);
    // An engine that dies in the middle of a reply.
    if (body?.messages?.[0]?.content === 'die half way') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half' } }] })}\n\n`);
      return void setTimeout(() => res.destroy(), 50);
    }
    const answer = (await routes[`${req.method} ${pathname}`]?.(body)) ?? [404, { error: 'not found' }];
    if (typeof answer === 'string') return res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer);
    const [status, reply] = Array.isArray(answer) ? answer : [200, answer];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  })
  .listen(port, '127.0.0.1');
