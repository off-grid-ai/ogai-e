import type { EngineType } from '@ogai/router';
import { LLAMA_DEVICE_ROWS, llamaLoadFor, microBatchFor, type LlamaChip } from './chips';
import type { ResolvedModel } from './models';

type KvType = 'f16' | 'q8_0' | 'q4_0';

/**
 * How a model loads, in the names OGAI-E's server takes on POST /v1/models/load. Everything is optional; what you
 * leave out is set to what measured best on the chip it lands on.
 */
export interface LoadSettings {
  /** Tokens the chat can hold. */
  context?: number;
  /** Tokens read at once. */
  batch?: number;
  /** Tokens the chip works through at once, up to `batch`. */
  micro_batch?: number;
  threads?: number;
  /** Layers on the GPU or NPU; the rest run on the CPU. One number, or one for each chip it may land on. */
  gpu_layers?: number | Partial<Record<LlamaChip, number>>;
  /** How the conversation is kept in memory: f16 is exact, q8_0 takes half the space. A chip that needs f16 gets f16. */
  kv_cache?: KvType | { k: KvType; v: KvType };
  /** Off everywhere when false; 'auto' lets llama.cpp decide. A chip that gives wrong answers with it keeps it off. */
  flash_attention?: boolean | 'auto';
  /** Write several tokens at a time. `mtp` uses the model's own extra layers, or `model` when they come as a file. */
  speculative?: { kind: 'ngram' | 'mtp' | 'draft' | 'dflash' | 'eagle3'; model?: string; max?: number };
  /** Memory for prompts already read, in MiB. */
  prompt_cache_mib?: number;
  /** Replaces the model's own chat format. */
  chat_template?: string;
  /** Read the weights from the file as they are needed, instead of copying them into memory. */
  map_weights?: boolean;
  /** False keeps the weights as they are in the file. With `map_weights` it is the least memory a model can take. */
  repack?: boolean;
  /** The most memory models may take, in MiB. Left out: the share this kind of phone allows (.gguf chat models). */
  memory_limit_mib?: number;
  /** LiteRT only: load the part of the model that reads pictures, or sound. Ask only for what the model has. */
  vision?: boolean;
  audio?: boolean;
  /** Core ML picture models: how this one was converted. Its Neural Engine load depends on it. */
  attention?: 'split_einsum' | 'original';
  /** Whether pictures and sound are read on the GPU. */
  projector_on_gpu?: boolean;
  /** Kokoro only: the voice to load. A request for another one changes it. */
  voice?: string;
}

const SPECULATIVE_TYPE = {
  ngram: 'ngram-cache',
  mtp: 'mtp',
  draft: 'draft-simple',
  dflash: 'draft-dflash',
  eagle3: 'draft-eagle3'
} as const;

type Flash = 'on' | 'off' | 'auto';
/** A chip that needs it off keeps it off, whatever was asked for. */
function flashFor(chip: Flash, asked: LoadSettings['flash_attention']): Flash {
  if (chip === 'off' || asked === false) return 'off';
  return asked === 'auto' ? 'auto' : chip;
}

/** The parameters llama.rn loads a model with, on one chip. */
export function llamaParams(
  at: { os: 'ios' | 'android'; gpuDevice?: string },
  role: EngineType,
  model: Pick<ResolvedModel, 'path' | 'ctx' | 'pooling'>,
  chip: LlamaChip,
  settings: LoadSettings = {}
): Record<string, unknown> {
  const row = LLAMA_DEVICE_ROWS[chip];
  const context = settings.context ?? model.ctx;
  // A text to embed or rank is read in one go, so the batch holds all of it.
  const batch = settings.batch ?? (role === 'chat' ? row.batch : context);
  const flash = flashFor(row.flashAttn, settings.flash_attention);
  const kv =
    typeof settings.kv_cache === 'string'
      ? { k: settings.kv_cache, v: settings.kv_cache }
      : (settings.kv_cache ?? { k: 'q8_0', v: 'q8_0' });
  const place = llamaLoadFor(at.os, chip, at.gpuDevice);
  const { speculative } = settings;
  const layers = typeof settings.gpu_layers === 'object' ? settings.gpu_layers[chip] : settings.gpu_layers;
  return {
    model: model.path,
    n_ctx: context,
    n_batch: batch,
    n_ubatch: settings.micro_batch ?? (role === 'chat' ? microBatchFor(chip, batch, context) : batch),
    flash_attn_type: flash,
    use_mlock: false,
    ...(settings.threads !== undefined ? { n_threads: settings.threads } : {}),
    ...(settings.map_weights !== undefined ? { use_mmap: settings.map_weights } : {}),
    ...(settings.repack === false ? { no_extra_bufts: true } : {}),
    ...(settings.prompt_cache_mib !== undefined ? { state_cache_budget_mb: settings.prompt_cache_mib } : {}),
    ...(settings.chat_template ? { chat_template: settings.chat_template } : {}),
    // Naming a cache type at all makes some Adreno drivers refuse the load, so a chip that needs f16 gets none named.
    ...(role === 'chat' && row.quantizedKv ? { cache_type_k: kv.k, cache_type_v: kv.v } : {}),
    ...(role === 'embed' ? { embedding: true, ...(model.pooling ? { pooling_type: model.pooling } : {}) } : {}),
    ...(role === 'rerank' ? { embedding: true, pooling_type: 'rank' } : {}),
    ...(speculative
      ? {
          speculative: { enabled: true, type: SPECULATIVE_TYPE[speculative.kind] },
          ...(speculative.max !== undefined ? { spec_draft_n_max: speculative.max } : {}),
          ...(speculative.model ? { model_draft: speculative.model } : {})
        }
      : {}),
    ...place,
    ...(layers !== undefined && place.n_gpu_layers > 0 ? { n_gpu_layers: layers } : {})
  };
}
