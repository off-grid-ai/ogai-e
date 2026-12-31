// OGAI-E contract: one request and response shape for every modality, runtime and device, used by both apps.
// Desktop serves it over HTTP (/v1/run and the OpenAI routes), mobile calls it in-process. Shaped like
// OpenRouter's: the caller may pin an engine (runtime) and device, or give provider-style preferences.

export const ENGINE_TYPES = ['chat', 'embed', 'rerank', 'label', 'ocr', 'image', 'video', 'stt', 'tts'] as const;
export type EngineType = (typeof ENGINE_TYPES)[number];

/** Runtimes OGAI-E can route to. Open-ended: a host may register a runtime not listed here. */
export type EngineRuntime =
  | 'llama.cpp'
  | 'ik_llama.cpp'
  | 'nord'
  | 'mlx'
  | 'sd.cpp'
  | 'whisper.cpp'
  | 'onnxruntime'
  | 'sherpa-onnx'
  | 'litert'
  | 'litert-lm'
  | 'executorch'
  | 'coreml'
  | 'mnn'
  | 'genie'
  | 'qnn'
  | 'openvino'
  | 'fastflowlm'
  | 'tensorrt-llm'
  | 'vllm'
  | (string & {});

/** Compute units. Each is probed on the machine, never assumed. */
export const ENGINE_DEVICES = [
  'cuda',
  'metal',
  'rocm',
  'vulkan',
  'sycl',
  'opencl',
  'directml',
  'webgpu',
  'ane',
  'hexagon',
  'tensor-tpu',
  'mediatek-apu',
  'samsung-npu',
  'intel-npu',
  'amd-npu',
  'edgetpu',
  'cpu'
] as const;
export type EngineDevice = (typeof ENGINE_DEVICES)[number];

/** Device families the ranking table is keyed by (RUNTIMES.md). */
export type EngineDeviceClass =
  | 'mac-apple-silicon'
  | 'iphone'
  | 'nvidia-pc'
  | 'amd-intel-gpu-pc'
  | 'x86-cpu'
  | 'snapdragon-phone'
  | 'mediatek-phone'
  | 'pixel-tensor'
  | 'exynos-phone'
  | 'win-npu-snapdragon'
  | 'win-npu-intel'
  | 'win-npu-amd';

/** Weight file formats. A model lists the files it has; a runtime lists the formats it reads. */
export type EngineFormat =
  | 'gguf'
  | 'gguf-nvq2'
  | 'nord-pack'
  | 'mlx'
  | 'onnx'
  | 'tflite'
  | 'litertlm'
  | 'pte'
  | 'mlpackage'
  | 'mnn'
  | 'qnn-bin'
  | 'openvino-ir'
  | 'safetensors'
  /** Hugging Face safetensors quantized for GPU serving (vLLM reads them as they are). */
  | 'awq'
  | 'gptq'
  | 'fp8'
  | (string & {});

/** speed: fastest for one request. throughput: most tokens a second across many requests at once (teams,
 *  agents, batch jobs). memory: smallest file. quality: most bits. */
export type EngineSort = 'speed' | 'throughput' | 'memory' | 'quality';

/** OpenRouter-style routing preferences. */
export interface ProviderPrefs {
  /** Runtimes to try first, in this order. */
  order?: EngineRuntime[];
  /** Devices to try first, in this order (a person's backend setting); the rest stay as fallbacks. */
  prefer_devices?: EngineDevice[];
  /** Only these runtimes. */
  only?: EngineRuntime[];
  /** Never these runtimes. */
  ignore?: EngineRuntime[];
  /** Try the next candidate when one fails before any output. Default: on, unless engine or device is pinned. */
  allow_fallbacks?: boolean;
  /** How to order what is left. Default: speed, or throughput while the host is busy (RouteContext.concurrency). */
  sort?: EngineSort;
}

export interface EngineRequest {
  type: EngineType;
  model: string;
  /** Pin a runtime. */
  engine?: EngineRuntime;
  /** Pin a device. */
  device?: EngineDevice;
  provider?: ProviderPrefs;
  /** Type-specific input: messages, prompt, audio, text... (the OpenAI body for that route). */
  input: Record<string, unknown>;
  params?: Record<string, unknown>;
  stream?: boolean;
}

/** One file a model can be run from. */
export interface EngineModelFile {
  format: EngineFormat;
  bytes: number;
  /** Bits per weight, when known (quality sort prefers more bits). */
  bits?: number;
}

export interface EngineModel {
  id: string;
  types: readonly EngineType[];
  files: readonly EngineModelFile[];
}

/** What a host can run: registered once per runtime it carries. */
export interface RuntimeCapability {
  runtime: EngineRuntime;
  types: readonly EngineType[];
  formats: readonly EngineFormat[];
  devices: readonly EngineDevice[];
}

export interface InventoryDevice {
  device: EngineDevice;
  usable: boolean;
  /** Why it is not usable (driver, missing pack...). */
  reason?: string;
  /** Memory this device can give a model (VRAM, or RAM for unified memory and CPU). */
  memoryBytes?: number;
}

/** What the device probe found on this machine. */
export interface DeviceInventory {
  deviceClass: EngineDeviceClass;
  /** The chip generation, when the probe knows it (e.g. 'tensor-g6'): picks speed rows measured on that chip. */
  chip?: string;
  devices: readonly InventoryDevice[];
}

/** What ran, returned with every response. Nothing falls back silently. */
export interface EngineRunMeta {
  engine: EngineRuntime;
  device: EngineDevice;
  format: EngineFormat;
  /** Candidates tried before this one, each with why it was skipped. */
  fallback_from: { engine: EngineRuntime; device: EngineDevice; reason: string }[];
  /** Why this runtime and device were picked, when step-time routing ranked them (expected time and its source). */
  why?: string;
}
