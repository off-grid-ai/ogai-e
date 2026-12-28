// OGAI-E step-time routing: rank chips by how long THIS step should take on each, not by one fixed order.
// expected time = prompt tokens / the chip's read speed + reply tokens / its write speed + load time (when the model
// is not loaded there yet). A chip that reads fast but writes slowly (the Tensor TPU) wins a long prompt with a short
// reply and loses a chat; a chip that wins both (the Hexagon NPU) wins every step. Speeds are measured on real phones:
// every row cites its run, and a cell with no measured row falls back to the rank table (ranking.ts).
import type { EngineDevice, EngineDeviceClass, EngineRequest, EngineRuntime, EngineType } from './contract';

export interface SpeedRow {
  deviceClass: EngineDeviceClass;
  type: EngineType;
  runtime: EngineRuntime;
  device: EngineDevice;
  /** Prompt tokens read per second. */
  readTokS: number;
  /** Reply tokens written per second. */
  writeTokS: number;
  /** Time to load the model on this runtime and device, when measured. */
  loadMs?: number;
  /** Only for this chip generation (DeviceInventory.chip, e.g. 'tensor-g6'); left out = every chip of the class. */
  chip?: string;
  /** Only for models whose id contains this (case ignored, e.g. 'gemma-4-e2b'); left out = every model. */
  model?: string;
  /** Where the numbers come from: a benchmark file or a gate run. */
  source: string;
}

/** The shape of one step: how much it reads and how much it is expected to write. */
export interface StepShape {
  promptTokens: number;
  replyTokens: number;
}

/**
 * Measured chat speeds, 1B-class models (Llama 3.2 1B, Gemma 3 1B), Q4_0 on llama.cpp. Snapdragon from
 * benchmarks/data/snapdragon.csv (Galaxy S24 Ultra, 8 Gen 3: the slower of the two NPU generations measured).
 * Tensor from the in-app tpu13-pre / tpu11-g5 runs on a Pixel 10 (27 Dec 2026): reads at ~3,300 prompt tokens,
 * where routing by length matters. Exynos from the lgpu-cli-e1s run (Galaxy S24, Exynos 2400).
 */
export const ENGINE_SPEED_SEED: readonly SpeedRow[] = [
  {
    deviceClass: 'snapdragon-phone',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'hexagon',
    readTokS: 4276,
    writeTokS: 70.1,
    source: 'benchmarks/data/snapdragon.csv S24 Ultra'
  },
  {
    deviceClass: 'snapdragon-phone',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'cpu',
    readTokS: 277,
    writeTokS: 54.0,
    source: 'benchmarks/data/snapdragon.csv S24 Ultra'
  },
  {
    deviceClass: 'snapdragon-phone',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'opencl',
    readTokS: 588,
    writeTokS: 26.2,
    source: 'benchmarks/data/snapdragon.csv S24 Ultra'
  },
  {
    deviceClass: 'pixel-tensor',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'cpu',
    readTokS: 386,
    writeTokS: 36.9,
    source: 'tpu13-pre + tpu11-g5 Pixel 10, in app'
  },
  {
    deviceClass: 'pixel-tensor',
    type: 'chat',
    runtime: 'litert-lm',
    device: 'tensor-tpu',
    readTokS: 458,
    writeTokS: 17.1,
    source: 'tpu13-pre + tpu11-g5 Pixel 10, in app'
  },
  {
    deviceClass: 'exynos-phone',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'cpu',
    readTokS: 239,
    writeTokS: 43.1,
    source: 'lgpu-cli-e1s Galaxy S24 (Exynos 2400)'
  },
  {
    deviceClass: 'exynos-phone',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'vulkan',
    readTokS: 723,
    writeTokS: 29.9,
    source: 'lgpu-cli-e1s Galaxy S24 (Exynos 2400)'
  },
  // Tensor G6 (Pixel 11, build CD1A.261005.003, Android 17), 28 Dec 2026, 256-token prompt / 256-token reply.
  // TPU = Google AI Edge Gallery 1.0.25 benchmark with Google's own G6 builds (p11requeue Gallery runs);
  // CPU = OGAI-E llama.cpp pack, llama-bench pp256/tg256 (h2h-p11-1646). Gemma 4 E2B: the TPU wins reading AND writing.
  {
    deviceClass: 'pixel-tensor',
    chip: 'tensor-g6',
    model: 'gemma-4-e2b',
    type: 'chat',
    runtime: 'litert-lm',
    device: 'tensor-tpu',
    readTokS: 5816,
    writeTokS: 44.6,
    source: 'Gallery 1.0.25 Pixel 11 cubs, gemma-4-E2B-it_Google_Tensor_G6.litertlm'
  },
  {
    deviceClass: 'pixel-tensor',
    chip: 'tensor-g6',
    model: 'gemma-4-e2b',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'cpu',
    readTokS: 281,
    writeTokS: 20.0,
    source: 'h2h-p11-1646 Pixel 11 cubs, gemma-4-E2B-it Q4_K_M'
  },
  {
    deviceClass: 'pixel-tensor',
    chip: 'tensor-g6',
    type: 'chat',
    runtime: 'litert-lm',
    device: 'tensor-tpu',
    readTokS: 734,
    writeTokS: 34.6,
    source: 'Gallery 1.0.25 Pixel 11 cubs, Gemma3-1B-IT w4a16 G6 AOT'
  },
  {
    deviceClass: 'pixel-tensor',
    chip: 'tensor-g6',
    type: 'chat',
    runtime: 'llama.cpp',
    device: 'cpu',
    readTokS: 540,
    writeTokS: 56.7,
    source: 'h2h-p11-1646 Pixel 11 cubs, gemma-3-1b-it Q4_0'
  }
];

/**
 * The measured row for one cell: rows for this chip and this model beat rows for this chip, which beat rows for any
 * chip. A row naming a chip or a model never applies to another one.
 */
export function pickSpeedRow(
  rows: readonly SpeedRow[],
  cell: { deviceClass: EngineDeviceClass; chip?: string; modelId: string; type: EngineType; device: EngineDevice },
  runtimes: readonly EngineRuntime[]
): SpeedRow | undefined {
  const id = cell.modelId.toLowerCase();
  let best: SpeedRow | undefined;
  let bestScore = -1;
  for (const r of rows) {
    if (r.deviceClass !== cell.deviceClass || r.type !== cell.type || r.device !== cell.device) continue;
    if (!runtimes.includes(r.runtime)) continue;
    if (r.chip !== undefined && r.chip !== cell.chip) continue;
    if (r.model !== undefined && !id.includes(r.model.toLowerCase())) continue;
    const score = (r.chip === undefined ? 0 : 2) + (r.model === undefined ? 0 : 1);
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

/** Reply length to plan for when the request gives no max_tokens. */
export const DEFAULT_STEP_REPLY_TOKENS = 256;

const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join(' ');
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return textOf(v.content ?? v.text ?? v.prompt ?? v.input ?? v.messages ?? '');
  }
  return '';
};

/**
 * The step's shape from the request: prompt tokens from params.prompt_tokens when the host counted them, else about
 * four characters per token; reply tokens from max_tokens (or max_completion_tokens), else DEFAULT_STEP_REPLY_TOKENS.
 */
export function stepShape(req: Pick<EngineRequest, 'input' | 'params'>): StepShape {
  const p = req.params ?? {};
  const counted = Number(p.prompt_tokens);
  const promptTokens =
    Number.isFinite(counted) && counted > 0 ? counted : Math.ceil(textOf(req.input.messages ?? req.input).length / 4);
  const max = Number(p.max_tokens ?? p.max_completion_tokens ?? req.input.max_tokens);
  return { promptTokens, replyTokens: Number.isFinite(max) && max > 0 ? max : DEFAULT_STEP_REPLY_TOKENS };
}

/** Expected milliseconds for a step on one measured runtime and device. */
export function expectedStepMs(shape: StepShape, row: SpeedRow, loaded: boolean): number {
  return (
    (shape.promptTokens / row.readTokS) * 1000 +
    (shape.replyTokens / row.writeTokS) * 1000 +
    (loaded ? 0 : (row.loadMs ?? 0))
  );
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** One line saying why a step got its place: shown in the plan and in ran_on. */
export function stepTimeReason(shape: StepShape, row: SpeedRow, loaded: boolean): string {
  const ms = expectedStepMs(shape, row, loaded);
  const load = !loaded && row.loadMs ? ` + ${(row.loadMs / 1000).toFixed(1)} s load` : '';
  return (
    `expected ${(ms / 1000).toFixed(1)} s: ${fmt(shape.promptTokens)} prompt tokens at ${fmt(row.readTokS)}/s + ` +
    `${fmt(shape.replyTokens)} reply tokens at ${row.writeTokS}/s${load} (${row.source})`
  );
}
