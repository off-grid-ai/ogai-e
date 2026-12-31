// A Mac's engines are one program each, built for Metal, that also runs on the processor when told to use no graphics
// chip. Lemonade knows a processor engine only as a program of its own, so on a Mac it has none to offer. Every call to
// Lemonade passes here: "cpu" goes out as the Metal program without its chip, and comes back named "cpu".
import type { LemonadeSystemInfo } from '@ogai/router';
import type { LemonadeHost } from './lemonade-run.js';

type Options = Record<string, unknown>;

interface OneProgram {
  /** Load options that keep the Metal program off the graphics chip, and the ones that undo them. */
  without: Options;
  withChip: Options;
  /** Whether a loaded model has them. */
  isWithout: (options: Options) => boolean;
}

const NO_GPU = '-ng';

/** The engines with one program for both, by recipe. The picture engine is told in its own flags (pictures/run.ts). */
const ONE_PROGRAM = {
  llamacpp: {
    without: { llamacpp_device: 'none' },
    withChip: { llamacpp_device: 'auto' },
    isWithout: ({ llamacpp_device: device }) => device === 'none'
  },
  whispercpp: {
    without: { whispercpp_args: NO_GPU },
    withChip: {},
    isWithout: ({ whispercpp_args: args }) => typeof args === 'string' && args.split(/\s+/).includes(NO_GPU)
  }
} as const satisfies Record<string, OneProgram>;

export type OneProgramRecipe = keyof typeof ONE_PROGRAM;

const LOAD = '/api/v1/load';
const HEALTH = '/api/v1/health';
const SYSTEM = '/api/v1/system-info';

/** The options Lemonade takes for a load that names `cpu` or `metal`; any other load is left as it is. */
function outgoing(load: Options, recipes: readonly OneProgramRecipe[]): Options {
  const recipe = recipes.find(name => `${name}_backend` in load);
  if (!recipe) return load;
  const backend = `${recipe}_backend`;
  const { without, withChip }: OneProgram = ONE_PROGRAM[recipe];
  if (load[backend] === 'cpu') return { ...load, [backend]: 'metal', ...without };
  return load[backend] === 'metal' ? { ...load, ...withChip } : load;
}

interface Health {
  all_models_loaded?: { recipe?: string; recipe_options?: Options }[];
}

function nameProcessor(health: Health, recipes: readonly OneProgramRecipe[]): Health {
  for (const { recipe, recipe_options: options } of health.all_models_loaded ?? []) {
    const one = recipes.find(name => name === recipe);
    if (one && options && (ONE_PROGRAM[one] as OneProgram).isWithout(options)) options[`${one}_backend`] = 'cpu';
  }
  return health;
}

function offerProcessor(info: LemonadeSystemInfo, recipes: readonly OneProgramRecipe[]): LemonadeSystemInfo {
  for (const recipe of recipes) {
    const backends = info.recipes?.[recipe]?.backends;
    if (backends?.metal?.state === 'installed') backends.cpu = { state: 'installed' };
  }
  return info;
}

/** The same host, with a processor to run these recipes on. */
export function withProcessor(host: LemonadeHost, recipes: readonly OneProgramRecipe[]): LemonadeHost {
  if (!recipes.length) return host;
  const send = host.fetch ?? fetch;
  const read = async <T>(reply: Response, change: (body: T) => T): Promise<Response> =>
    reply.ok ? Response.json(change((await reply.json()) as T)) : reply;
  return {
    ...host,
    fetch: async (url, init) => {
      const route = url.slice(host.url.length);
      if (route === LOAD && typeof init.body === 'string')
        return send(url, { ...init, body: JSON.stringify(outgoing(JSON.parse(init.body) as Options, recipes)) });
      const reply = await send(url, init);
      if (route === HEALTH) return read<Health>(reply, health => nameProcessor(health, recipes));
      if (route === SYSTEM) return read<LemonadeSystemInfo>(reply, info => offerProcessor(info, recipes));
      return reply;
    }
  };
}
