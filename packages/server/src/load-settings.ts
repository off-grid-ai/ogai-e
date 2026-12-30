// How a model loads, in named settings. They come over HTTP from any page that can reach this server, so each one is
// checked here and only these ever become engine flags: a raw flag could name a file for the engine to write.

type KvType = 'f16' | 'q8_0' | 'q4_0';

/** What POST /v1/models/load takes. Everything is optional; what you leave out, the engine decides. */
export interface LoadSettings {
  /** Tokens each chat can hold. */
  context?: number;
  /** Chats that run at the same time, each with the whole context. 1 when left out. */
  parallel?: number;
  /** All the chats share one `context` between them, so one long chat can use the whole of it while the others are short.
   *  Left out, each chat gets the whole `context` to itself, which takes more memory. */
  shared_context?: boolean;
  /** The chip to load on: cuda, vulkan, metal or cpu. */
  device?: string;
  /** How the conversation is kept in memory: f16 is exact, q8_0 takes half the space, q4_0 a quarter.
   *  One for both halves, or one for each: `v` is the half that loses more when it is made small. */
  kv_cache?: KvType | { k: KvType; v: KvType };
  flash_attention?: boolean;
  /** Layers on the GPU; the rest run on the CPU. */
  gpu_layers?: number;
  threads?: number;
  /** Tokens read at once. */
  batch?: number;
  /** Tokens the chip works through at once, up to `batch`. Raise it when part of the model runs on the CPU. */
  micro_batch?: number;
  /** The fewest tokens a picture is turned into. Models that click on what they see need this. */
  image_min_tokens?: number;
  /** Memory for prompts already read, in MiB. */
  prompt_cache_mib?: number;
  /** Tokens between the points a conversation can be rewound to. */
  checkpoint_step?: number;
  /** Write several tokens at a time. */
  speculative?: {
    /** `ngram` reuses earlier text, `mtp` the model's own extra layers, the others a second, smaller model. */
    kind: 'ngram' | 'mtp' | 'draft' | 'dflash' | 'eagle3';
    /** The second model's file. */
    model?: string;
    /** The most tokens written ahead. */
    max?: number;
  };
}

const SPEC_TYPE = {
  ngram: 'ngram-cache',
  mtp: 'draft-mtp',
  draft: 'draft-simple',
  dflash: 'draft-dflash',
  eagle3: 'draft-eagle3'
} as const;

const NUMBERS: Partial<Record<keyof LoadSettings, { flags: string[]; least: number }>> = {
  gpu_layers: { flags: ['-ngl'], least: 0 },
  threads: { flags: ['-t'], least: 1 },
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
  'kv_cache',
  'flash_attention',
  'speculative',
  ...Object.keys(NUMBERS)
]);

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
  const options: Record<string, string | number> = {};
  if (settings.device !== undefined) {
    if (typeof settings.device !== 'string' || !/^[a-z]+$/.test(settings.device))
      throw wrong('"device" must be a chip, such as cuda, vulkan, metal or cpu.');
    options[`${recipe ?? 'llamacpp'}_backend`] = settings.device;
  }
  if (settings.context !== undefined) options.ctx_size = whole('context', settings.context, 1);
  if (recipe !== 'llamacpp') {
    const only = Object.keys(settings).find(name => name !== 'device' && name !== 'context');
    if (only) throw wrong(`"${only}" is for llama.cpp models; this one runs on ${recipe ?? 'another engine'}.`);
    return options;
  }
  const chats = settings.parallel === undefined ? 1 : whole('parallel', settings.parallel, 1);
  const args: string[] = [];
  // The service multiplies the context by its own count of chats, so for one shared context it is not told the count.
  if (settings.shared_context === true && chats > 1) {
    options.parallel_requests = 0;
    args.push('--parallel', String(chats), '--kv-unified');
  } else options.parallel_requests = chats;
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
  if (packed || settings.flash_attention !== undefined)
    args.push('--flash-attn', packed || settings.flash_attention ? 'on' : 'off');
  args.push(...speculativeArgs(settings));
  if (args.length) options.llamacpp_args = args.join(' ');
  return options;
}

function speculativeArgs({ speculative, gpu_layers }: LoadSettings): string[] {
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
  // The flags travel as one line, so a quote or line break in a path could start another flag.
  if (typeof speculative.model !== 'string' || /["'\r\n]/.test(speculative.model))
    throw wrong('"speculative.model" must be a file path without quotes.');
  args.push('--spec-draft-model', `"${speculative.model}"`);
  if (gpu_layers !== undefined) args.push('--spec-draft-ngl', String(gpu_layers));
  return args;
}
