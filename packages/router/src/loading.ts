// How a model gets onto a chip, and what is known of it once it is there: the bodies of /v1/models/pull, /load and
// /loaded. The one definition, for the server, the SDK and the phone, so no two can disagree about a field.
import type { EngineRanOn } from './engine';
import type { LoadFailureFacts } from './load-failure';

export type KvType = 'f16' | 'q8_0' | 'q4_0';

/** How a model loads. What you leave out, the engine decides. */
export interface LoadSettings {
  /** Tokens each chat can hold. */
  context?: number;
  /** The chip to load on: `cuda`, `vulkan`, `metal`, `intel-npu` or `cpu`. Left out, the best one that can hold the
   *  model. The Intel NPU is only used when named, and compiles a model for minutes before its first answer. */
  device?: string;
  /** With `device`: may it load on the next chip when that one can't? No when left out. */
  allow_fallbacks?: boolean;
  /** Keep it in memory when other models need room. It stays until you unload it, or load it with this off. */
  keep_loaded?: boolean;

  // From here on, llama.cpp models only.

  /** Chats that run at the same time, each with the whole context. 1 when left out. `auto` is as many as the free
   *  memory holds, sharing at least one `context` between them; `up_to` is the same with your own limit. */
  parallel?: number | 'auto' | { up_to: number };
  /** All the chats share one `context` between them, so one long chat can use the whole of it while the others are short.
   *  Left out, each chat gets the whole `context` to itself, which takes more memory. */
  shared_context?: boolean;
  /** How the conversation is kept in memory: `f16` is exact, `q8_0` takes half the space, `q4_0` a quarter.
   *  One for both halves, or one for each: `v` is the half that loses more when it is made small. */
  kv_cache?: KvType | { k: KvType; v: KvType };
  /** Off everywhere when false; `auto` lets llama.cpp decide. A chip known to answer wrongly with it keeps it off. */
  flash_attention?: boolean | 'auto';
  /** Layers on the GPU or NPU; the rest run on the CPU. One number, or one for each chip it may land on. */
  gpu_layers?: number | Partial<Record<string, number>>;
  /** Layers of a mixture-of-experts model whose experts stay in the computer's own memory, counted from the first. */
  cpu_experts?: number;
  threads?: number;
  /** How hard the threads wait for work, from 0 to 100. With 0, several models can share the processor. */
  busy_wait?: number;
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
  speculative?: Speculative;

  // Phones only for now: the server refuses these.

  /** Replaces the model's own chat format. */
  chat_template?: string;
  /** Read the weights from the file as they are needed, instead of copying them into memory. */
  map_weights?: boolean;
  /** False keeps the weights as they are in the file. With `map_weights` it is the least memory a model can take. */
  repack?: boolean;
  /** Whether pictures and sound are read on the GPU. */
  projector_on_gpu?: boolean;
}

export interface Speculative {
  /** `ngram` reuses earlier text, `mtp` the model's own extra layers, the others a second, smaller model. */
  kind: 'ngram' | 'mtp' | 'draft' | 'dflash' | 'eagle3';
  /** The second model's file, on the server's disk. */
  model?: string;
  /** The most tokens written ahead. */
  max?: number;
}

/** A model in memory, as the engine reports it. */
export interface LoadedModel {
  model: string;
  /** The engine it is loaded in: `llama.cpp`, `litert-lm`, `mlx`... */
  runtime: string;
  /** The chip it is loaded on. */
  device: string;
  /** The chips tried first, each with the reason it did not load there. Empty when the first choice took it. */
  fallback_from: EngineRanOn['fallback_from'];
  /** Set when it loaded without the speculative decoding it was asked to use, and says why. */
  speculative_off?: string;
  keep_loaded: boolean;
  /** Layers on the graphics chip, of all the model has. The rest run on the CPU. */
  layers?: { gpu: number; total: number };
  /** Tokens each chat can hold. */
  context?: number;
  /** Chats it runs at the same time. */
  parallel?: number;
  /** The most chats the free memory could hold, when it was loaded with `parallel` as `auto` or `up_to`. */
  parallel_max?: number;
  /** Set when it is in memory twice, to hear two recordings at once. */
  copies?: number;
  /** It reads pictures. */
  vision?: boolean;
  /** The word that stands for a picture in a raw prompt. */
  media_marker?: string;
  /** The model's own chat template. */
  chat_template?: string;
}

/** A model whose engine stopped on its own. It loads again on its next request. */
export interface StoppedModel {
  model: string;
  reason: string;
  /** The cause, when the engine's own words name one: `out_of_memory`, `gpu_fault`... */
  code?: string;
  /** What the engine named, such as the kind of model it does not know. */
  facts?: LoadFailureFacts;
}

/** What a load is doing now: starting on a chip, or moving on from one that could not take the model. */
/** A model, or the engine it needs, arriving. The numbers are bytes. */
export interface PullProgress {
  phase: 'downloading';
  done: number;
  total: number;
}

export type LoadProgress =
  | { phase: 'loading'; device?: string }
  | { phase: 'moving'; from: string; reason: string }
  | { phase: 'without_speculative'; reason: string };
