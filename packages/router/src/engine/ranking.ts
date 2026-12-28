// OGAI-E speed ranking: which runtime and device answer fastest, per device class and type.
// Seeded from published benchmarks (RUNTIMES.md in this package, citation keys in `source`). Our own gate runs on
// real devices replace seed rows as they land; only real chips set speed. rank 1 = fastest. A cell with no
// published number has no row, so the router falls back to its default device order there. planRoute uses this
// table when the app passes none. `source` "OVERNIGHT-Lnnn" is a line of the 27 Dec 2026 OGAI-E gate run on real devices.
import type { EngineDevice, EngineDeviceClass, EngineRuntime, EngineType } from './contract';

export interface RankRow {
  deviceClass: EngineDeviceClass;
  type: EngineType;
  runtime: EngineRuntime;
  device: EngineDevice;
  rank: number;
  /** Citation key in RUNTIMES.md, or a gate run id. */
  source: string;
}

const rows = (
  deviceClass: EngineDeviceClass,
  type: EngineType,
  source: string,
  ...order: [EngineRuntime, EngineDevice][]
): RankRow[] => order.map(([runtime, device], i) => ({ deviceClass, type, runtime, device, rank: i + 1, source }));

export const ENGINE_RANKING_SEED: readonly RankRow[] = [
  // chat
  // A1; ANE (ANEMLL) last: Metal answers 2.4x faster with a 6x faster first word; the ANE is for low power or a busy
  // GPU, which the request asks for with prefer_devices (OVERNIGHT 2026-12-27 L1118, L1204).
  ...rows(
    'mac-apple-silicon',
    'chat',
    'A1 OVERNIGHT-L1118 L1204',
    ['mlx', 'metal'],
    ['llama.cpp', 'metal'],
    ['anemll', 'ane']
  ),
  // A3: MLX-Swift won on Qwen (61.2 tok/s); LiteRT-LM was measured on Gemma only (55.4 vs MLX 47.5), so MLX leads
  // until a family-aware row says otherwise.
  ...rows('iphone', 'chat', 'A3', ['mlx', 'metal'], ['litert-lm', 'metal'], ['llama.cpp', 'metal'], ['coreml', 'ane']),
  // Intel Lunar Lake (Arc 140V + AI Boost NPU) is this class: chat on the GPU, the NPU only when asked
  // (Vulkan 55.6 vs NPU 11.7 tok/s, L1019; routed both ways on build 8, L1190; OVERNIGHT 2026-12-27).
  ...rows(
    'amd-intel-gpu-pc',
    'chat',
    'V1 OVERNIGHT-L1019 L1190',
    ['llama.cpp', 'vulkan'],
    ['llama.cpp', 'rocm'],
    ['llama.cpp', 'intel-npu']
  ),
  // L2: one request at a time, llama.cpp is as fast or faster than vLLM, and it reads GGUF; on our RTX PRO 6000,
  // Qwen3-4B, one request: llama.cpp Q8_0 225 vs vLLM FP8 203 tok/s (benchmarks/data/parallel-serving.csv). vLLM is
  // next on the same card; it leads when many requests run at once (throughput.ts).
  ...rows('nvidia-pc', 'chat', 'L2 BENCH-vllm-rtxpro6000', ['llama.cpp', 'cuda'], ['vllm', 'cuda']),
  ...rows('x86-cpu', 'chat', 'I1', ['ik_llama.cpp', 'cpu'], ['llama.cpp', 'cpu']),
  // Our core on the Hexagon NPU leads: on the S25 Ultra it ties Genie on prompt reading (4,519 vs 4,545 tok/s) and
  // writes 25% faster (134 vs 109 tok/s); Genie was dropped from the product (OVERNIGHT 2026-12-27 L382-387).
  // Snapdragon 8 Gen 2/3: the Hexagon build reads prompts 5-10x faster than the GPU, 12-25x the CPU (L1197); S24 long prompt: first word 0.97 vs 6.5 s on the CPU, writing 48.5 vs 40 (L977).
  // Without the NPU, the CPU writes fastest: S24U, Gemma 3 1B, same prompts, all answers right: llama.cpp CPU 60.6,
  // LiteRT GPU 45.6, llama.cpp OpenCL 42.9, LiteRT CPU 34.4 tok/s (L1238; LiteRT GPU over its CPU also L999).
  // Measured on a 1B model with short prompts: bigger models may favour the GPU.
  ...rows(
    'snapdragon-phone',
    'chat',
    'Q3 Q4 M1 OVERNIGHT-L382 L977 L1197 L1238 L999',
    ['llama.cpp', 'hexagon'],
    ['litert-lm', 'hexagon'],
    ['llama.cpp', 'cpu'],
    ['litert-lm', 'opencl'],
    ['llama.cpp', 'opencl'],
    ['mnn', 'opencl'],
    ['litert-lm', 'cpu'],
    ['mnn', 'cpu']
  ),
  // Mali (Tab S10+, G720): llama.cpp on the CPU reads prompts faster than any Vulkan tile shape (287 vs 151 tok/s)
  // and LiteRT's GPU is below llama.cpp (OVERNIGHT 2026-12-27 L1202). This NPU build answers wrong (L1001), so it
  // is last until a build answers right.
  ...rows(
    'mediatek-phone',
    'chat',
    'OVERNIGHT-L1202 L1001',
    ['llama.cpp', 'cpu'],
    ['llama.cpp', 'vulkan'],
    ['litert-lm', 'opencl'],
    ['litert-lm', 'cpu'],
    ['litert-lm', 'mediatek-apu']
  ),
  // Tensor G5: the NPU answers right but writes 2-3.4x slower than the CPU (11.1 vs 38 tok/s L935, 17.1 vs 36.9
  // L976); a ~1,960-token prompt ties (4.0 vs 4.1 s, L971) (OVERNIGHT 2026-12-27).
  // The NPU has no row, so it comes after the CPU and after the GPUs in the default order.
  // Same model and prompts (Gemma 3 1B): llama.cpp's CPU writes fastest, 33.9 on the Pixel 9 Pro (G4) and 35.7 on
  // the Pixel 10 Pro (G5), against LiteRT GPU 25.6 / 16.8 and LiteRT CPU 19.3 / 22.8 tok/s (L1238).
  ...rows(
    'pixel-tensor',
    'chat',
    'OVERNIGHT-L935 L976 L971 L1238',
    ['llama.cpp', 'cpu'],
    ['litert-lm', 'cpu'],
    ['litert-lm', 'opencl']
  ),
  // Exynos 2400 (S24, Xclipse 940), Gemma 3 1B, every answer right: llama.cpp CPU 45.6, LiteRT GPU 31.7, LiteRT CPU
  // 30.6, llama.cpp Vulkan 28.5 tok/s, Vulkan's first word ~5x the CPU's (OVERNIGHT 2026-12-27 L1254).
  ...rows(
    'exynos-phone',
    'chat',
    'OVERNIGHT-L1254',
    ['llama.cpp', 'cpu'],
    ['litert-lm', 'opencl'],
    ['litert-lm', 'cpu'],
    ['llama.cpp', 'vulkan']
  ),
  ...rows('win-npu-snapdragon', 'chat', 'Q5', ['llama.cpp', 'hexagon'], ['llama.cpp', 'cpu']),
  ...rows('win-npu-intel', 'chat', 'O1', ['openvino', 'intel-npu']),
  ...rows('win-npu-amd', 'chat', 'F1', ['fastflowlm', 'amd-npu'], ['llama.cpp', 'vulkan']),
  // embeddings
  // Snapdragon (Nord 5): search on the NPU takes 26-30 ms a passage against 60-66 on the CPU (OVERNIGHT 2026-12-27 L1070).
  ...rows('snapdragon-phone', 'embed', 'OVERNIGHT-L1070', ['llama.cpp', 'hexagon'], ['llama.cpp', 'cpu']),
  // image
  ...rows('mac-apple-silicon', 'image', 'D1', ['mlx', 'metal'], ['sd.cpp', 'metal']),
  ...rows('iphone', 'image', 'D2', ['coreml', 'ane']),
  ...rows('snapdragon-phone', 'image', 'D3 D4', ['qnn', 'hexagon'], ['litert', 'opencl']),
  // video
  ...rows('mac-apple-silicon', 'video', 'W1', ['mlx', 'metal'], ['sd.cpp', 'metal']),
  // speech to text
  ...rows('mac-apple-silicon', 'stt', 'S1', ['coreml', 'ane'], ['mlx', 'metal'], ['whisper.cpp', 'metal']),
  ...rows('iphone', 'stt', 'S1 S2', ['coreml', 'ane']),
  ...rows('nvidia-pc', 'stt', 'S3 S5', ['onnxruntime', 'cuda']),
  ...rows('x86-cpu', 'stt', 'S4 S5', ['onnxruntime', 'cpu'], ['whisper.cpp', 'cpu']),
  // text to speech
  ...rows('iphone', 'tts', 'T1', ['coreml', 'ane']),
  ...rows('snapdragon-phone', 'tts', 'T2', ['sherpa-onnx', 'cpu']),
  ...rows('mediatek-phone', 'tts', 'T2', ['sherpa-onnx', 'cpu']),
  ...rows('pixel-tensor', 'tts', 'T2', ['sherpa-onnx', 'cpu']),
  ...rows('exynos-phone', 'tts', 'T2', ['sherpa-onnx', 'cpu']),
  ...rows('x86-cpu', 'tts', 'T2 T3', ['sherpa-onnx', 'cpu'], ['onnxruntime', 'cpu'])
];
