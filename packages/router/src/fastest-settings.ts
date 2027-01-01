// The fastest settings for a chat model on a computer, and the kinds of model worth keeping loaded. Pure: the host reads
// the hardware and the model.
import type { EngineType } from './engine';
import { GPU_FIT_MARGIN_GB, KV_GB_PER_1K_TOKENS, SHARED_MEMORY_SHARE } from './together';

export type GpuPlacement = 'auto' | 'manual';
export type SpeedKvCache = 'f16' | 'q8_0' | 'q4_0';
export type SpeedSpeculativeMode = 'off' | 'ngram' | 'mtp' | 'draft' | 'dflash';

/** Tokens an MTP model writes ahead: llama.cpp's own default, and over twice as fast in its tests (PR #22673). On Metal
 *  the kernels that speed up checking them start at this many (PR #29869). */
export const MTP_DRAFT_TOKENS = 3;
/** Share of the computer's memory the chat model may use. */
const CHAT_RAM_SHARE = 0.65;
/** Kept free within that share, GB. */
const CHAT_RESERVE_GB = 1.5;
/** From this much memory, GB, the small models stay loaded; from the second, the picture model too. */
const ROOM_FOR_SMALL_MODELS_GB = 16;
const ROOM_FOR_PICTURES_GB = 32;

export interface SpeedMachine {
  /** The chip chat runs on, or null for the processor alone. */
  gpu: 'Metal' | 'CUDA' | 'Vulkan' | null;
  totalRamGb: number;
  /** A graphics card's own memory. Left out when it is not known, and on a Mac, which shares the computer's. */
  gpuMemoryGb?: number | null;
  /** Cores to use when the model runs on the processor: the fast ones, where a computer has two kinds. */
  performanceCores: number;
}

export interface SpeedModel {
  /** Weights plus projector and companion files, GB. */
  weightsGb: number;
  /** It can write several tokens at once: the head is in the file, or in one beside it. */
  hasMtpHead: boolean;
  /** The person picked a model to draft with, which is kept. */
  own?: { mode: 'draft' | 'dflash'; draftMax: number };
}

export interface FastestSettings {
  gpuPlacement: GpuPlacement;
  /** Layers on the graphics chip when placed by hand: 99 for all, 0 for none. */
  gpuLayers: number;
  speculativeDecoding: SpeedSpeculativeMode;
  speculativeDraftMax: number;
  kvCacheType: SpeedKvCache;
  flashAttn: boolean;
  /** 0: the engine chooses. */
  threads: number;
}

const conversationGb = (ctxSize: number, kv: SpeedKvCache): number => (ctxSize / 1000) * KV_GB_PER_1K_TOKENS[kv];

/** Full precision when memory holds the conversation that way, else the lightest step down that fits. */
function kvCache(ctxSize: number, totalRamGb: number, weightsGb: number): SpeedKvCache {
  const room = totalRamGb * CHAT_RAM_SHARE - weightsGb - CHAT_RESERVE_GB;
  return (['f16', 'q8_0'] as const).find(kv => conversationGb(ctxSize, kv) <= room) ?? 'q4_0';
}

/** What the graphics chip can hold, GB: a part of the computer's memory on a Mac, the card's own elsewhere. */
function graphicsMemoryGb({ gpu, totalRamGb, gpuMemoryGb }: SpeedMachine): number {
  if (gpu === 'Metal') return totalRamGb * SHARED_MEMORY_SHARE;
  // Memory that is not known never counts as enough.
  return gpuMemoryGb ?? 0;
}

/**
 * The fastest settings for a model on a computer. llama.cpp places the layers and picks its threads when there is a
 * graphics chip. Writing tokens ahead pays only when the whole model fits on it: the head takes the same memory, and with
 * experts left on the processor answers got slower (7.0 against 9.1 tokens a second). A processor has no such memory to
 * share. Without a head nothing is drafted: guessing from the text so far was slower at every size (PR #5479).
 */
export function planFastestSettings(machine: SpeedMachine, model: SpeedModel, ctxSize: number): FastestSettings {
  const { gpu } = machine;
  const kvCacheType = kvCache(ctxSize, machine.totalRamGb, model.weightsGb);
  const needs = model.weightsGb + conversationGb(ctxSize, kvCacheType) + GPU_FIT_MARGIN_GB;
  const ahead = model.hasMtpHead && (!gpu || needs <= graphicsMemoryGb(machine));
  return {
    gpuPlacement: 'auto',
    gpuLayers: gpu ? 99 : 0,
    speculativeDecoding: model.own?.mode ?? (ahead ? 'mtp' : 'off'),
    speculativeDraftMax: model.own?.draftMax ?? (ahead ? MTP_DRAFT_TOKENS : 0),
    kvCacheType,
    flashAttn: true,
    threads: gpu ? 0 : Math.max(1, machine.performanceCores)
  };
}

/** The kinds of model, besides chat, a computer with this much memory keeps loaded, so they answer at once. */
export function worthKeepingLoaded(totalRamGb: number): EngineType[] {
  if (totalRamGb < ROOM_FOR_SMALL_MODELS_GB) return [];
  const small: EngineType[] = ['stt', 'tts', 'embed'];
  return totalRamGb < ROOM_FOR_PICTURES_GB ? small : ['image', ...small];
}
