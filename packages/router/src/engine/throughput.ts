// OGAI-E throughput: which runtime serves the most tokens a second when many requests arrive at once (a team, a
// swarm of agents, a batch job). One request wants the fastest single answer (ranking.ts); many want the engine that
// batches them (vLLM's continuous batching and paged KV cache). The router picks by this table when the caller asks
// for sort "throughput", or when the host says it is already busy (RouteContext.concurrency). Rows are cited like
// the speed table; `source` keys are in RUNTIMES.md, "BENCH-" keys are our own runs in benchmarks/data.
import type { EngineDevice, EngineFormat, EngineType, RuntimeCapability } from './contract';
import type { RankRow } from './ranking';

const rows = (
  deviceClass: RankRow['deviceClass'],
  type: EngineType,
  source: string,
  ...order: [RankRow['runtime'], EngineDevice][]
): RankRow[] => order.map(([runtime, device], i) => ({ deviceClass, type, runtime, device, rank: i + 1, source }));

export const ENGINE_THROUGHPUT_SEED: readonly RankRow[] = [
  // L2: at one request vLLM and llama.cpp are close; as requests grow vLLM's total tokens a second climbs while
  // llama.cpp's stays about flat, even tuned for parallel slots. BENCH-vllm-rtxpro6000 (Qwen3-4B, RTX PRO 6000):
  // at 64 requests vLLM FP8 8,217 vs llama.cpp Q8_0 with 64 slots 1,932 tok/s (benchmarks/data/parallel-serving.csv).
  ...rows('nvidia-pc', 'chat', 'L2 BENCH-vllm-rtxpro6000', ['vllm', 'cuda'], ['llama.cpp', 'cuda']),
  ...rows('amd-intel-gpu-pc', 'chat', 'L2', ['vllm', 'rocm'], ['llama.cpp', 'rocm'], ['llama.cpp', 'vulkan'])
];

/** With this many requests already in flight on the host, a request with no sort of its own is ranked for
 *  throughput. BENCH-vllm-rtxpro6000: llama.cpp leads at 1 request (225 vs 203 tok/s), vLLM by 8 (1,550 vs 1,134). */
export const THROUGHPUT_FROM_CONCURRENCY = 4;

/** The formats vLLM reads: Hugging Face safetensors, as they are or quantized (AWQ, GPTQ, FP8). Not GGUF:
 *  llama.cpp reads that best, so a GGUF-only model never routes to vLLM. */
export const VLLM_FORMATS: readonly EngineFormat[] = ['safetensors', 'awq', 'gptq', 'fp8'];
/** Chat (with pictures, for vision models), embeddings and rerank (vLLM's pooling models). */
export const VLLM_TYPES: readonly EngineType[] = ['chat', 'embed', 'rerank'];

/** What a host found about vLLM on this machine. */
export interface VllmFacts {
  platform: string;
  /** Running under WSL 2 (Linux kernel on Windows): vLLM runs there as on Linux. */
  wsl?: boolean;
  /** An NVIDIA driver answered (nvidia-smi). */
  nvidia: boolean;
  /** A ROCm stack answered (rocminfo / amd-smi). */
  rocm: boolean;
  /** vLLM is installed and imports, or the reason it is not. */
  installed: boolean;
  reason?: string;
}

/** vLLM as a runtime this host can route to: its devices, and the ones it cannot use with why. */
export function vllmEngines(facts: VllmFacts): {
  capability?: RuntimeCapability;
  unavailable: {
    runtime: 'vllm';
    device: EngineDevice;
    types: EngineType[];
    reason: { code: string; detail?: string };
  }[];
} {
  const types = [...VLLM_TYPES];
  const wanted: EngineDevice[] = [...(facts.nvidia ? ['cuda' as const] : []), ...(facts.rocm ? ['rocm' as const] : [])];
  const refuse = (code: string, detail: string) => ({
    unavailable: (wanted.length ? wanted : (['cuda'] as EngineDevice[])).map(device => ({
      runtime: 'vllm' as const,
      device,
      types,
      reason: { code, detail }
    }))
  });
  if (facts.platform !== 'linux') {
    return refuse('unsupported-os', 'vLLM runs on Linux and on Windows through WSL 2.');
  }
  if (!wanted.length) return refuse('no-device', 'vLLM needs an NVIDIA (CUDA) or AMD (ROCm) GPU.');
  if (!facts.installed) return refuse('not-installed', facts.reason ?? 'vLLM is not installed yet.');
  return { capability: { runtime: 'vllm', types, formats: [...VLLM_FORMATS], devices: wanted }, unavailable: [] };
}
