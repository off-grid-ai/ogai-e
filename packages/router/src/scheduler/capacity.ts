// How many requests each engine really runs at once on one device. The scheduler opens that many slots per lane and
// queues the rest, so an engine is never handed more than it can serve and never left idle while work waits.
// Pure: the host passes what it measured (llama-server slots, vLLM's max_num_seqs, RAM); defaults cover the rest.
import type { EngineDevice, EngineRuntime, EngineType } from '../engine/contract';
import { mediaWorkerCount } from '../gateway-concurrency';

/** vLLM's own default for max_num_seqs: its continuous batcher runs this many sequences per step. */
export const VLLM_DEFAULT_MAX_NUM_SEQS = 256;
/** TensorRT-LLM's in-flight batcher, when the host gives no max_batch_size. */
export const TENSORRT_LLM_DEFAULT_BATCH = 64;

export interface CapacityInput {
  runtime: EngineRuntime;
  type: EngineType;
  device: EngineDevice;
  /** llama-server's `--parallel` slots for this model (llmSlotPlan). */
  slots?: number;
  /** vLLM's `--max-num-seqs`, or TensorRT-LLM's max batch size. */
  maxBatch?: number;
  /** RAM on this machine, for the engines that run one process per request (whisper, Kokoro). */
  totalRamGb?: number;
}

export interface Capacity {
  /** Requests this engine runs at once on this device. */
  capacity: number;
  /** Why: the engine's own lever, in a few words, for logs and /v1/queue. */
  lever: string;
}

/** Runtimes that serve an NPU one stream at a time: their compiled graphs run requests back to back. */
const NPU_SERIAL: readonly EngineRuntime[] = [
  'openvino',
  'qnn',
  'genie',
  'fastflowlm',
  'litert',
  'litert-lm',
  'executorch',
  'coreml',
  'anemll',
  'mnn'
];

const whole = (n: number | undefined): number | undefined =>
  n !== undefined && Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;

/**
 * The engine's real capacity on one device:
 * - llama.cpp and ik_llama.cpp: the server's `-np` slots over one unified KV pool (1 until the host says more).
 * - vLLM: max_num_seqs (256 by default); it batches them itself, so the lane admits that many.
 * - TensorRT-LLM: its in-flight batch size.
 * - sd.cpp: one picture or clip per process.
 * - whisper.cpp, sherpa-onnx, and text-to-speech: one process or worker per request, by RAM (1 to 4).
 * - Embeddings and rerank on ONNX: one worker; the host coalesces requests into one batch.
 * - NPU runtimes: one stream at a time.
 * - MLX: one request at a time (mlx_lm.server), unless the host measured more slots.
 * Anything else: one, until the host says more.
 */
export function engineCapacity(input: CapacityInput): Capacity {
  const { runtime, type } = input;
  const slots = whole(input.slots);
  const batch = whole(input.maxBatch);
  const media = mediaWorkerCount(input.totalRamGb ?? 0);
  if (runtime === 'llama.cpp' || runtime === 'ik_llama.cpp' || runtime === 'nord') {
    return { capacity: slots ?? 1, lever: 'llama-server slots (-np) over one unified KV pool' };
  }
  if (runtime === 'vllm') {
    return { capacity: batch ?? VLLM_DEFAULT_MAX_NUM_SEQS, lever: 'vLLM continuous batching (max_num_seqs)' };
  }
  if (runtime === 'tensorrt-llm') {
    return { capacity: batch ?? TENSORRT_LLM_DEFAULT_BATCH, lever: 'TensorRT-LLM in-flight batching' };
  }
  if (runtime === 'sd.cpp' || type === 'image' || type === 'video') {
    return { capacity: 1, lever: 'one generation per diffusion process' };
  }
  if (type === 'stt' || type === 'tts') {
    return { capacity: slots ?? media, lever: 'one speech process or worker per request, by RAM' };
  }
  if (type === 'embed' || type === 'rerank') {
    return { capacity: slots ?? 1, lever: 'one worker; requests coalesce into one batch' };
  }
  if (NPU_SERIAL.includes(runtime)) {
    return { capacity: slots ?? 1, lever: 'one stream at a time on the NPU' };
  }
  if (runtime === 'mlx') return { capacity: slots ?? 1, lever: 'mlx_lm.server runs one request at a time' };
  return { capacity: slots ?? batch ?? 1, lever: 'one at a time until the host measures more' };
}
