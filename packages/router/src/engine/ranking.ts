// OGAI-E speed ranking: which runtime and device answer fastest, per device class and type.
// Seeded from published benchmarks (RUNTIMES.md in this package, citation keys in `source`). Our own gate runs on
// real devices replace seed rows as they land; only real chips set speed. rank 1 = fastest. A cell with no
// published number has no row, so the router falls back to its default device order there.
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
  ...rows('mac-apple-silicon', 'chat', 'A1', ['mlx', 'metal'], ['llama.cpp', 'metal']),
  // A3: MLX-Swift won on Qwen (61.2 tok/s); LiteRT-LM was measured on Gemma only (55.4 vs MLX 47.5), so MLX leads
  // until a family-aware row says otherwise.
  ...rows('iphone', 'chat', 'A3', ['mlx', 'metal'], ['litert-lm', 'metal'], ['llama.cpp', 'metal'], ['coreml', 'ane']),
  ...rows('amd-intel-gpu-pc', 'chat', 'V1', ['llama.cpp', 'vulkan'], ['llama.cpp', 'rocm']),
  ...rows('x86-cpu', 'chat', 'I1', ['ik_llama.cpp', 'cpu'], ['llama.cpp', 'cpu']),
  // Q1: Genie wins prompt reading by ~13x; answer speed is about equal to llama.cpp.
  ...rows('snapdragon-phone', 'chat', 'Q1 Q3 Q4 M1',
    ['genie', 'hexagon'], ['litert-lm', 'hexagon'], ['mnn', 'opencl'], ['mnn', 'cpu'], ['llama.cpp', 'opencl'], ['llama.cpp', 'cpu']),
  ...rows('mediatek-phone', 'chat', 'M2', ['litert-lm', 'mediatek-apu']),
  ...rows('win-npu-snapdragon', 'chat', 'Q5', ['llama.cpp', 'hexagon'], ['llama.cpp', 'cpu']),
  ...rows('win-npu-intel', 'chat', 'O1', ['openvino', 'intel-npu']),
  ...rows('win-npu-amd', 'chat', 'F1', ['fastflowlm', 'amd-npu'], ['llama.cpp', 'vulkan']),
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
