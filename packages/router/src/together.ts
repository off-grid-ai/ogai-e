// Several chat models in memory at once: one decision, from the computer and the models, about how each one loads so that
// they all fit. Pure: the host reads the hardware and the files.
//
// Measured on an RTX PRO 6000 (96 GB) with a 13.6-core CPU quota and six models at 16K: with about half their expert
// layers on the CPU all six fit in about 85 GB, and 2 threads for each model that never busy-wait gave 26-46 tokens a
// second each. With 16-24 threads each they held one another back and gave 4-10.
import { LLM_COMPUTE_BUFFER_MB, kvBytesPerToken, type KvElement, type KvShape } from './gateway-concurrency';
import type { LoadSettings } from './loading';

/** Memory of 1,000 tokens of conversation, GB, for a model whose header does not say. */
export const KV_GB_PER_1K_TOKENS: Record<KvElement, number> = { f16: 0.16, q8_0: 0.085, q4_0: 0.05 };
/** Graphics memory left free, GB. */
export const GPU_FIT_MARGIN_GB = 1;
/** The part of its memory a computer lets a chip that shares it use. */
export const SHARED_MEMORY_SHARE = 0.75;

/** The context each kept model launches with. */
export const TOGETHER_CONTEXT = 16_384;
/** Share of RAM the models may hold on the CPU side (spilled experts and layers). */
const RAM_SHARE = 0.8;
/** RAM left for the app and the OS, GB. */
const RAM_RESERVE_GB = 2;
/** Share of an MoE model's weights in its expert tensors (the part `n-cpu-moe` moves). Kept low
 *  so a spill never moves less than the plan counts on. */
const MOE_EXPERT_SHARE = 0.85;
/** More threads per model stop paying once the model runs mostly on the GPU. */
const MAX_THREADS_PER_MODEL = 8;
/** `n-gpu-layers` for "every layer on the GPU". */
export const ALL_GPU_LAYERS = 999;

const COMPUTE_BUFFER_GB = LLM_COMPUTE_BUFFER_MB / 1024;
const KV_ORDER: KvElement[] = ['f16', 'q8_0', 'q4_0'];

export interface TogetherMachine {
  /** Memory the GPU can hold models in, GB: VRAM on a card, the Metal working set on a Mac.
   *  Null when there is no usable GPU. */
  gpuMemoryGb: number | null;
  /** GPU and CPU share one memory (Apple Silicon): spilling to the CPU frees nothing. */
  unifiedMemory: boolean;
  totalRamGb: number;
  /** Cores the process may use: the logical count capped by any container CPU quota. */
  usableCores: number;
  /** GPU memory other engines already hold, GB. */
  reservedGpuGb?: number;
  /** RAM other engines already hold, GB. */
  reservedRamGb?: number;
}

/** A GPU that reports at least this share of the machine's RAM shares that memory with the CPU
 *  (a DGX Spark's GB10 reports the whole 128 GB). */
const SHARED_GPU_RAM_SHARE = 0.85;

/**
 * The GPU memory the planner may use, and whether the CPU shares it. A Mac and a board whose GPU
 * reports about all of the machine's RAM (DGX Spark) share one memory: the GPU gets the working-set
 * share of RAM and spilling to the CPU frees nothing. An ARM Linux GPU that reports no memory is
 * taken as shared too (nvidia-smi gives none on GB10). Counting such memory twice, once as VRAM and
 * once as RAM, would plan a launch that runs out of memory.
 */
export function togetherGpuMemory(input: {
  platform: string;
  arch: string;
  /** A GPU engine found a usable device. */
  gpuPresent: boolean;
  /** The memory the GPU reports, GB, or null when it reports none. */
  reportedGpuGb: number | null;
  totalRamGb: number;
}): Pick<TogetherMachine, 'gpuMemoryGb' | 'unifiedMemory'> {
  const shared = { gpuMemoryGb: input.totalRamGb * SHARED_MEMORY_SHARE, unifiedMemory: true };
  // An Intel Mac keeps its models in RAM: its engines run on the processor.
  if (input.platform === 'darwin') return input.arch === 'arm64' ? shared : { gpuMemoryGb: null, unifiedMemory: false };
  if (!input.gpuPresent) return { gpuMemoryGb: null, unifiedMemory: false };
  if (input.reportedGpuGb === null)
    return input.platform === 'linux' && input.arch === 'arm64' ? shared : { gpuMemoryGb: null, unifiedMemory: false };
  if (input.reportedGpuGb >= input.totalRamGb * SHARED_GPU_RAM_SHARE) return shared;
  return { gpuMemoryGb: input.reportedGpuGb, unifiedMemory: false };
}

export interface TogetherModel {
  id: string;
  /** The main GGUF, GB. */
  weightsGb: number;
  /** The vision projector, GB (0 when none). It stays on the GPU. */
  mmprojGb: number;
  /** A mixture-of-experts model (GGUF expert_count above zero). */
  isMoe: boolean;
  /** Repeating layers (GGUF block_count). */
  layers: number;
  /** The attention shape from the GGUF header; null falls back to a safe per-token estimate. */
  kvShape?: KvShape | null;
}

export interface TogetherPlacement {
  id: string;
  nGpuLayers: number;
  /** Leading layers whose expert tensors stay on the CPU (MoE only). */
  nCpuMoe: number;
  ctxSize: number;
  kvCacheType: KvElement;
  threads: number;
  /** Busy-wait percent while waiting for work; 0 lets several engines share the cores. */
  poll: 0;
  /** What this model holds on the GPU and in RAM, GB. */
  gpuGb: number;
  ramGb: number;
}

export type TogetherFailure = 'memory' | 'cpu';

export interface PlacedTogether {
  fits: boolean;
  /** Why the set does not fit; absent when it fits. */
  reason?: TogetherFailure;
  /** One plain line for the person when the set does not fit. */
  message?: string;
  /** Each model's settings. When the set does not fit, the closest attempt (for the memory bar). */
  models: TogetherPlacement[];
  gpuBudgetGb: number;
  ramBudgetGb: number;
  gpuUsedGb: number;
  ramUsedGb: number;
  threadsTotal: number;
}

function kvGb(model: TogetherModel, ctxSize: number, kv: KvElement): number {
  if (model.kvShape) return (ctxSize * kvBytesPerToken(model.kvShape, kv, kv)) / 1024 ** 3;
  return (ctxSize / 1000) * KV_GB_PER_1K_TOKENS[kv];
}

/** Whether a whole model and its context fit in this much graphics memory, with the margin llama.cpp keeps. */
export function fitsGpu(model: TogetherModel, ctxSize: number, kv: KvElement, gpuMemoryGb: number): boolean {
  return model.weightsGb + model.mmprojGb + kvGb(model, ctxSize, kv) + GPU_FIT_MARGIN_GB <= gpuMemoryGb;
}

/** Threads per model: an even share of the usable cores, never above the per-model cap. */
export function togetherThreads(usableCores: number, modelCount: number): number {
  if (modelCount <= 0) return 0;
  return Math.max(1, Math.min(MAX_THREADS_PER_MODEL, Math.floor(usableCores / modelCount)));
}

interface Placement {
  nGpuLayers: number;
  nCpuMoe: number;
  gpuGb: number;
  ramGb: number;
}

/**
 * Place every model at one KV cache type. On a discrete card the GPU overflow first goes to the MoE
 * models' experts, in proportion to their expert weights (the cheapest bytes to move: only the
 * active experts are read per token), then to whole layers of the dense models. Returns the GPU
 * memory still short (0 when everything fits the GPU budget).
 */
function place(
  models: TogetherModel[],
  ctxSize: number,
  kv: KvElement,
  machine: TogetherMachine,
  gpuBudgetGb: number
): { placements: Placement[]; gpuShortGb: number } {
  const need = models.map(m => m.weightsGb + m.mmprojGb + kvGb(m, ctxSize, kv) + COMPUTE_BUFFER_GB);
  // No GPU: everything runs from RAM.
  if (machine.gpuMemoryGb === null || machine.gpuMemoryGb <= 0) {
    return {
      placements: need.map(ramGb => ({ nGpuLayers: 0, nCpuMoe: 0, gpuGb: 0, ramGb })),
      gpuShortGb: 0
    };
  }
  const full = need.reduce((a, b) => a + b, 0);
  const placements: Placement[] = need.map(gpuGb => ({
    nGpuLayers: ALL_GPU_LAYERS,
    nCpuMoe: 0,
    gpuGb,
    ramGb: 0
  }));
  let overflow = Math.max(0, full - gpuBudgetGb);
  // Unified memory: moving tensors to the CPU frees nothing.
  if (overflow <= 0 || machine.unifiedMemory) return { placements, gpuShortGb: overflow };

  const expertGb = models.map(m => (m.isMoe && m.layers > 0 ? m.weightsGb * MOE_EXPERT_SHARE : 0));
  const totalExpertGb = expertGb.reduce((a, b) => a + b, 0);
  if (totalExpertGb > 0) {
    const wanted = Math.min(overflow, totalExpertGb);
    models.forEach((m, i) => {
      const experts = expertGb[i];
      if (experts <= 0) return;
      const share = (wanted * experts) / totalExpertGb;
      const layers = Math.min(m.layers, Math.ceil((m.layers * share) / experts));
      const moved = (experts * layers) / m.layers;
      placements[i] = {
        ...placements[i],
        nCpuMoe: layers,
        gpuGb: placements[i].gpuGb - moved,
        ramGb: moved
      };
      overflow -= moved;
    });
  }
  if (overflow > 0) {
    // Dense layers next: weights and their share of the KV cache move together.
    const dense = models
      .map((m, i) => ({
        m,
        i,
        layerGb: (m.weightsGb + kvGb(m, ctxSize, kv)) / Math.max(1, m.layers)
      }))
      .filter(({ m }) => !m.isMoe && m.layers > 0);
    const denseGb = dense.reduce((a, { m, layerGb }) => a + layerGb * m.layers, 0);
    if (denseGb > 0) {
      const wanted = Math.min(overflow, denseGb);
      for (const { m, i, layerGb } of dense) {
        const share = (wanted * layerGb * m.layers) / denseGb;
        const off = Math.min(m.layers, Math.ceil(share / layerGb));
        const moved = off * layerGb;
        placements[i] = {
          ...placements[i],
          nGpuLayers: m.layers - off,
          gpuGb: placements[i].gpuGb - moved,
          ramGb: moved
        };
        overflow -= moved;
      }
    }
  }
  return { placements, gpuShortGb: Math.max(0, overflow) };
}

const round = (gb: number): number => Math.round(gb * 100) / 100;

/**
 * Settings for every model to stay loaded at once, or a clear "won't fit". Tries the KV cache at
 * f16, then q8_0, then q4_0, and returns the first that fits the GPU and RAM budgets. Threads are
 * an even share of the usable cores, so their total never exceeds the CPU quota; more models than
 * cores does not fit.
 */
export function placeTogether(
  machine: TogetherMachine,
  models: TogetherModel[],
  ctxSize = TOGETHER_CONTEXT
): PlacedTogether {
  const gpuBudgetGb =
    machine.gpuMemoryGb && machine.gpuMemoryGb > 0
      ? Math.max(0, machine.gpuMemoryGb - (machine.reservedGpuGb ?? 0) - GPU_FIT_MARGIN_GB)
      : 0;
  const ramBudgetGb = Math.max(0, machine.totalRamGb * RAM_SHARE - (machine.reservedRamGb ?? 0) - RAM_RESERVE_GB);
  const threads = togetherThreads(machine.usableCores, models.length);
  const base = { gpuBudgetGb: round(gpuBudgetGb), ramBudgetGb: round(ramBudgetGb) };

  let attempt: PlacedTogether | null = null;
  for (const kv of KV_ORDER) {
    const { placements, gpuShortGb } = place(models, ctxSize, kv, machine, gpuBudgetGb);
    const plans = models.map((m, i) => ({
      id: m.id,
      ...placements[i],
      gpuGb: round(placements[i].gpuGb),
      ramGb: round(placements[i].ramGb),
      ctxSize,
      kvCacheType: kv,
      threads,
      poll: 0 as const
    }));
    const gpuUsedGb = placements.reduce((a, p) => a + p.gpuGb, 0);
    const ramUsedGb = placements.reduce((a, p) => a + p.ramGb, 0);
    attempt = {
      ...base,
      fits: gpuShortGb <= 0 && ramUsedGb <= ramBudgetGb,
      models: plans,
      gpuUsedGb: round(gpuUsedGb),
      ramUsedGb: round(ramUsedGb),
      threadsTotal: threads * models.length
    };
    if (attempt.fits) break;
  }
  const plan = attempt ?? {
    ...base,
    fits: true,
    models: [],
    gpuUsedGb: 0,
    ramUsedGb: 0,
    threadsTotal: 0
  };
  if (models.length > Math.max(1, Math.floor(machine.usableCores))) {
    return {
      ...plan,
      fits: false,
      reason: 'cpu',
      message: `${models.length} models need at least ${models.length} CPU cores; this machine allows ${Math.floor(machine.usableCores)}.`
    };
  }
  if (!plan.fits) {
    return {
      ...plan,
      reason: 'memory',
      message: 'These models do not fit in memory together. Remove one or pick smaller ones.'
    };
  }
  return plan;
}

/** How several models load so that they all stay in memory. */
export interface TogetherPlan {
  fits: boolean;
  /** Why they don't fit, and the same in words. */
  reason?: TogetherFailure;
  message?: string;
  /** Load each model with its `settings`. When they don't fit, the closest try. */
  models: { model: string; settings: LoadSettings; gpu_gb: number; ram_gb: number }[];
  gpu: { used_gb: number; budget_gb: number };
  ram: { used_gb: number; budget_gb: number };
  threads: number;
}

export function planTogether(machine: TogetherMachine, models: TogetherModel[], context?: number): TogetherPlan {
  const plan = placeTogether(machine, models, context);
  return {
    fits: plan.fits,
    ...(plan.reason ? { reason: plan.reason, message: plan.message } : {}),
    models: plan.models.map(({ id, gpuGb, ramGb, ...placed }) => ({
      model: id,
      settings: {
        context: placed.ctxSize,
        kv_cache: placed.kvCacheType,
        flash_attention: true,
        gpu_layers: placed.nGpuLayers,
        ...(placed.nCpuMoe > 0 ? { cpu_experts: placed.nCpuMoe } : {}),
        threads: placed.threads,
        busy_wait: placed.poll,
        // The memory counted here is for one chat at a time; left open, the first chat would load it again for more.
        parallel: 1,
        keep_loaded: true
      },
      gpu_gb: gpuGb,
      ram_gb: ramGb
    })),
    gpu: { used_gb: plan.gpuUsedGb, budget_gb: plan.gpuBudgetGb },
    ram: { used_gb: plan.ramUsedGb, budget_gb: plan.ramBudgetGb },
    threads: plan.threadsTotal
  };
}
