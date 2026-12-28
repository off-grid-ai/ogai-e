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
  }
];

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
