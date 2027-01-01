import type { EngineType, LoadSettings as SharedSettings } from '@ogai/router';
import { llamaDeviceRow, llamaLoadFor, microBatchFor, type LlamaChip } from './chips';
import type { ResolvedModel } from './models';

/** The settings a phone's engines take, of those a computer's do. The others are not accepted, rather than ignored. */
type OnPhones =
  | 'context'
  | 'batch'
  | 'micro_batch'
  | 'threads'
  | 'gpu_layers'
  | 'kv_cache'
  | 'flash_attention'
  | 'speculative'
  | 'prompt_cache_mib'
  | 'chat_template'
  | 'map_weights'
  | 'repack'
  | 'projector_on_gpu';

/**
 * How a model loads, in the names OGAI-E's server takes on POST /v1/models/load. Everything is optional; what you
 * leave out is set to what measured best on the chip it lands on.
 */
export interface LoadSettings extends Pick<SharedSettings, OnPhones> {
  /** The most memory models may take, in MiB. Left out: the share this kind of phone allows (.gguf chat models). */
  memory_limit_mib?: number;
  /** LiteRT only: load the part of the model that reads pictures, or sound. Ask only for what the model has. */
  vision?: boolean;
  audio?: boolean;
  /** Core ML picture models: how this one was converted. Its Neural Engine load depends on it. */
  attention?: 'split_einsum' | 'original';
  /** Kokoro only: the voice to load. A request for another one changes it. */
  voice?: string;
  /** Search on a Snapdragon's AI chip (.onnx) only: the same model as a .gguf, which splits the text and checks the chip. */
  tokenizer?: string;
  /** Picture labels only: what the model's outputs mean, in order. */
  labels?: string[];
  /** Picture labels only: how the model wants its pixels, as the mean and spread of each colour. */
  pixels?: { mean: number[]; std: number[] };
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
  at: { os: 'ios' | 'android'; gpuDevice?: string; hexagonArch?: number },
  role: EngineType,
  model: Pick<ResolvedModel, 'path' | 'ctx' | 'pooling'>,
  chip: LlamaChip,
  settings: LoadSettings = {}
): Record<string, unknown> {
  const row = llamaDeviceRow(chip, at.hexagonArch);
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
