// How a model loads, in named settings. They come over HTTP from any page that can reach this server, so each one is
// checked here and only these ever become engine flags: a raw flag could name a file for the engine to write.

import type { LoadSettings, Speculative } from '@ogai/router';

const SPEC_TYPE = {
  ngram: 'ngram-cache',
  mtp: 'draft-mtp',
  draft: 'draft-simple',
  dflash: 'draft-dflash',
  eagle3: 'draft-eagle3'
} as const satisfies Record<Speculative['kind'], string>;

const NUMBERS: Partial<Record<keyof LoadSettings, { flags: string[]; least: number }>> = {
  threads: { flags: ['-t'], least: 1 },
  busy_wait: { flags: ['--poll'], least: 0 },
  cpu_experts: { flags: ['--n-cpu-moe'], least: 0 },
  // A batch below 1 aborts llama-server.
  batch: { flags: ['-b'], least: 1 },
  micro_batch: { flags: ['-ub'], least: 1 },
  image_min_tokens: { flags: ['--image-min-tokens'], least: 1 },
  prompt_cache_mib: { flags: ['--cache-ram'], least: 0 },
  checkpoint_step: { flags: ['--checkpoint-min-step'], least: 1 }
};
const KNOWN = new Set([
  'context',
  'parallel',
  'shared_context',
  'device',
  'allow_fallbacks',
  'keep_loaded',
  'kv_cache',
  'flash_attention',
  'speculative',
  'gpu_layers',
  ...Object.keys(NUMBERS)
]);

/** Settings of the load itself, for any engine; everything else is llama.cpp's own. */
const ANY_ENGINE = new Set(['device', 'context', 'allow_fallbacks', 'keep_loaded']);

const wrong = (message: string): Error => Object.assign(new Error(message), { status: 400 });

function whole(name: string, value: unknown, least: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least)
    throw wrong(`"${name}" must be a whole number, ${least} or more.`);
  return value;
}

/** The engine service's load options for these settings. Throws with status 400 on one it can't take. */
export function loadOptions(recipe: string | undefined, settings: LoadSettings): Record<string, string | number> {
  const unknown = Object.keys(settings).find(name => !KNOWN.has(name));
  if (unknown) throw wrong(`"${unknown}" is not a load setting. Use ${[...KNOWN].join(', ')}.`);
  for (const name of ['allow_fallbacks', 'keep_loaded'] as const)
    if (settings[name] !== undefined && typeof settings[name] !== 'boolean') throw wrong(`"${name}" is true or false.`);
  const options: Record<string, string | number> = {};
  if (settings.device !== undefined) {
    if (typeof settings.device !== 'string' || !/^[a-z]+(-[a-z]+)*$/.test(settings.device))
      throw wrong('"device" must be a chip, such as cuda, vulkan, metal, intel-npu or cpu.');
    options[`${recipe ?? 'llamacpp'}_backend`] = settings.device;
  }
  if (settings.context !== undefined) options.ctx_size = whole('context', settings.context, 1);
  if (recipe !== 'llamacpp') {
    const only = Object.keys(settings).find(name => !ANY_ENGINE.has(name));
    if (only) throw wrong(`"${only}" is for llama.cpp models; this one runs on ${recipe ?? 'another engine'}.`);
    return options;
  }
  const chats = chatsIn(settings.parallel);
  // llama-server says how many layers it placed only at this level. It names no word of a conversation there.
  const args: string[] = ['-lv', '4'];
  // The service multiplies the context by its own count of chats, so for one shared context it is not told the count.
  if (settings.shared_context === true && chats > 1) {
    options.parallel_requests = 0;
    args.push('--parallel', String(chats), '--kv-unified');
  } else options.parallel_requests = chats;
  const layers = layersOn(settings.device, settings.gpu_layers);
  if (layers !== undefined) args.push('-ngl', String(layers));
  for (const [name, { flags, least }] of Object.entries(NUMBERS)) {
    const value = settings[name as keyof LoadSettings];
    if (value !== undefined) args.push(...flags, String(whole(name, value, least)));
  }
  const kv = typeof settings.kv_cache === 'string' ? { k: settings.kv_cache, v: settings.kv_cache } : settings.kv_cache;
  if (kv !== undefined) {
    if (![kv?.k, kv?.v].every(type => ['f16', 'q8_0', 'q4_0'].includes(type)))
      throw wrong('"kv_cache" must be f16, q8_0 or q4_0, or {"k": …, "v": …} with one of those each.');
    args.push('--cache-type-k', kv.k, '--cache-type-v', kv.v);
  }
  const packed = kv !== undefined && (kv.k !== 'f16' || kv.v !== 'f16');
  if (packed && settings.flash_attention === false)
    throw wrong('A smaller "kv_cache" needs flash attention. Leave "flash_attention" out, or use f16.');
  const flash = settings.flash_attention;
  if (flash !== undefined && flash !== 'auto' && typeof flash !== 'boolean')
    throw wrong('"flash_attention" is true, false or "auto".');
  if (packed) args.push('--flash-attn', 'on');
  else if (flash !== undefined) args.push('--flash-attn', flash === 'auto' ? 'auto' : flash ? 'on' : 'off');
  args.push(...speculativeArgs(settings, layers));
  options.llamacpp_args = args.join(' ');
  return options;
}

/** The chats asked for. The loader puts a number in place of `auto` and `up_to` before the engine sees them. */
function chatsIn(parallel: LoadSettings['parallel']): number {
  if (parallel === undefined || parallel === 'auto') return 1;
  if (!parallel || typeof parallel !== 'object') return whole('parallel', parallel, 1);
  whole('parallel.up_to', parallel.up_to, 1);
  return 1;
}

/** The layers to put on this chip. Every number is checked, also those for chips it may never reach. */
function layersOn(device: string | undefined, asked: LoadSettings['gpu_layers']): number | undefined {
  if (!asked || typeof asked !== 'object') return asked === undefined ? undefined : whole('gpu_layers', asked, 0);
  for (const [chip, layers] of Object.entries(asked)) whole(`gpu_layers.${chip}`, layers, 0);
  return device === undefined ? undefined : asked[device];
}

function speculativeArgs({ speculative }: LoadSettings, layers: number | undefined): string[] {
  if (speculative === undefined) return [];
  const type = SPEC_TYPE[speculative?.kind];
  if (!type) throw wrong(`"speculative.kind" must be ${Object.keys(SPEC_TYPE).join(', ')}.`);
  const args = ['--spec-type', type];
  if (speculative.max !== undefined)
    args.push('--spec-draft-n-max', String(whole('speculative.max', speculative.max, 1)));
  if (speculative.model === undefined) {
    if (speculative.kind !== 'ngram' && speculative.kind !== 'mtp')
      throw wrong(`"speculative.model" is missing: ${speculative.kind} needs a second model's file.`);
    return args;
  }
  // The file itself is given to the engine as one of the model's own (ModelLoader), never as a flag.
  if (typeof speculative.model !== 'string' || /["'\r\n]/.test(speculative.model))
    throw wrong('"speculative.model" must be a file path without quotes.');
  if (layers !== undefined) args.push('--spec-draft-ngl', String(layers));
  return args;
}
