import {
  ENGINE_RANKING_SEED,
  phoneEngines,
  type EngineDevice,
  type EngineFormat,
  type EngineRuntime,
  type EngineType,
  type HostEngines,
  type PhoneFacts
} from '@ogai/router';
import {
  appleChip,
  gpuVerdict,
  gpuVerdictSentence,
  hexagonArch,
  socVendor,
  textNpuBlock,
  type GpuVerdict,
  type LlamaDeviceInfo,
  type PhoneIdentity
} from './chips';
import { liteRtNpuDriverSentence, liteRtNpuSocOf, type LiteRtNpu } from './litertNpu';
import { pictureChips, runsQualcommPictures } from './media/chips';

/** Everything the router needs to know about this phone, read once. */
export interface Phone {
  identity: PhoneIdentity;
  facts: PhoneFacts;
  /** The engines and chips this package can run here, as the router sees them. */
  engines: HostEngines;
  /** The GPU llama.rn lists, by its device name ('GPUOpenCL', 'Vulkan0'), when it may be used. */
  gpuDevice?: string;
  gpu: GpuVerdict;
  /** The Hexagon NPU version (Snapdragon only). */
  hexagonArch?: number;
  /** The Apple chip (iPhone only). */
  appleChip?: string;
  /** This phone's NPU for LiteRT, as its own checks found it. */
  liteRtNpu?: LiteRtNpu;
  /** The devices llama.rn registered at start-up. */
  llamaDevices: LlamaDeviceInfo[];
}

interface EngineFile {
  runtime: EngineRuntime;
  format: EngineFormat;
  /** The model names it takes. The last engine of a kind takes the rest. */
  reads?: RegExp;
}
const GGUF: EngineFile = { runtime: 'llama.cpp', format: 'gguf' };
const SYSTEM: EngineFile = { runtime: 'system', format: 'system', reads: /^system$/ };

/** The engines this package runs for each kind, told apart by the model's file. The router knows more. */
const ENGINES: Readonly<Partial<Record<EngineType, readonly EngineFile[]>>> = {
  // An MLX model is a folder, named by the first weights file in it.
  chat: [
    { runtime: 'litert-lm', format: 'litertlm', reads: /\.litertlm$/i },
    { runtime: 'mlx', format: 'mlx', reads: /\.safetensors$/i },
    GGUF
  ],
  embed: [{ runtime: 'onnxruntime', format: 'onnx', reads: /\.onnx$/i }, GGUF],
  rerank: [GGUF],
  label: [{ runtime: 'executorch', format: 'pte' }],
  // Two speech models have no file: 'kokoro' keeps its own, and 'system' is the phone's own voice and recognition.
  stt: [{ runtime: 'whisper.cpp', format: 'ggml', reads: /\.bin$/i }, SYSTEM, GGUF],
  tts: [{ runtime: 'executorch', format: 'pte', reads: /^kokoro$/ }, SYSTEM, GGUF],
  // A model that is a folder is named by its main file; pictureModelIn finds it.
  image: [
    { runtime: 'mnn', format: 'mnn', reads: /\.mnn$/i },
    { runtime: 'qnn', format: 'qnn-bin', reads: /\.bin$/i },
    { runtime: 'coreml', format: 'mlpackage', reads: /\.mlmodelc$/i },
    { runtime: 'sd.cpp', format: 'gguf' }
  ],
  video: [{ runtime: 'sd.cpp', format: 'gguf' }]
};

const runsHere = (runtime: EngineRuntime, type: EngineType): boolean =>
  !!ENGINES[type]?.some(engine => engine.runtime === runtime);

/** The engine that runs a model, by its file. */
export function engineOf(model: string, type: EngineType = 'chat'): EngineFile {
  const engines = ENGINES[type] ?? [GGUF];
  return engines.find(({ reads }) => !reads || reads.test(fileOf(model))) ?? GGUF;
}

/** Engines the router's view of a phone does not have. */
function more(identity: PhoneIdentity, litert: boolean, hexagon: boolean): HostEngines['capabilities'] {
  const ios = identity.os === 'ios';
  return [
    ...(ios && litert
      ? [{ runtime: 'mlx', types: ['chat' as const], formats: ['mlx'], devices: ['metal' as const] }]
      : []),
    ...(!hexagon && runsQualcommPictures(identity)
      ? [{ runtime: 'qnn', types: ['image' as const], formats: ['qnn-bin'], devices: ['hexagon' as const] }]
      : []),
    // Qualcomm's libraries are the ones that draw, so the same chips take a search model prepared for them.
    ...(runsQualcommPictures(identity)
      ? [{ runtime: 'onnxruntime', types: ['embed' as const], formats: ['onnx'], devices: ['hexagon' as const] }]
      : []),
    // On Android a GGUF speech model stays on the CPU: Adreno drivers crashed in it.
    {
      runtime: 'llama.cpp',
      types: ['stt', 'tts'],
      formats: ['gguf'],
      devices: ios ? ['metal', 'cpu'] : ['cpu']
    },
    { runtime: 'system', types: ['stt', 'tts'], formats: ['system'], devices: ['cpu'] },
    { runtime: 'executorch', types: ['label'], formats: ['pte'], devices: ['cpu'] }
  ];
}

/** A file made for an NPU runs there and nowhere else. Any other file never runs there. */
function liteRtChips(devices: readonly EngineDevice[], model: string | undefined): EngineDevice[] {
  if (model === undefined) return [...devices];
  const forNpu = liteRtNpuSocOf(fileOf(model)) !== null;
  return devices.filter(device => (device === 'tensor-tpu') === forNpu);
}
export const fileOf = (model: string): string => model.split('?')[0].split('/').pop() ?? model;

/** Build the router's view of a phone from what it reports. Pure apart from its inputs, so tests run it in Node. */
export function phoneFrom(
  identity: PhoneIdentity,
  llamaDevices: LlamaDeviceInfo[],
  /** Chips the app measured itself, on this phone with this model, and found right. */
  verified: readonly EngineDevice[] = [],
  /** The model to run: some NPUs take only the models that were checked on them. */
  model?: string,
  /** LiteRT's own check of the NPU. Left out: this app has no LiteRT, and no MLX, which comes with it on iPhone. */
  litert?: { npu?: LiteRtNpu }
): Phone {
  const vendor = socVendor(identity);
  const gpu = gpuVerdict(identity, llamaDevices, verified.includes('opencl'));
  const npuBlock =
    identity.os === 'android' && vendor === 'qualcomm' && !verified.includes('hexagon')
      ? textNpuBlock(identity.socModel, model)
      : undefined;
  const htpListed = llamaDevices.some(d => d.deviceName.startsWith('HTP'));
  const hexagon = identity.os === 'android' && vendor === 'qualcomm' && !npuBlock && htpListed;
  const gpuDevice = gpu.supported ? gpu.device : undefined;
  const facts: PhoneFacts = {
    os: identity.os,
    vendor,
    hexagon,
    opencl: !!gpuDevice && /opencl/i.test(gpuDevice),
    vulkan: !!gpuDevice && /^vulkan/i.test(gpuDevice),
    tensorTpu: !!litert?.npu?.usable
  };
  const driver = litert?.npu && liteRtNpuDriverSentence(litert.npu);
  if (driver) facts.tensorTpuBlocked = driver;
  const runs = (runtime: EngineRuntime, type: EngineType): boolean =>
    runsHere(runtime, type) && (runtime !== 'litert-lm' || !!litert);
  const all = phoneEngines(facts);
  const { devices } = all.inventory;
  // Its NPU gets text models wrong, but draws: the phone has it, and only the picture engine may use it.
  const forPictures = runsQualcommPictures(identity) && !devices.some(({ device }) => device === 'hexagon');
  const npu = forPictures ? [{ device: 'hexagon' as const, usable: true }] : [];
  const engines: HostEngines = {
    inventory: { ...all.inventory, devices: [...devices, ...npu] },
    capabilities: [...all.capabilities, ...more(identity, !!litert, hexagon)]
      .map(cap => ({
        ...cap,
        types: cap.types.filter(t => runs(cap.runtime, t)),
        devices:
          cap.runtime === 'litert-lm'
            ? liteRtChips(cap.devices, model)
            : pictureChips(cap.runtime, cap.devices, identity, facts.opencl === true && vendor === 'qualcomm')
      }))
      .filter(cap => cap.types.length > 0 && cap.devices.length > 0),
    // Say exactly why a chip is off: the router's generic words, replaced by what we measured on this chip.
    unavailable: all.unavailable
      .filter(u => u.runtime !== 'qnn' || !runsQualcommPictures(identity))
      .map(u => ({ ...u, types: u.types.filter(t => runs(u.runtime, t)) }))
      .filter(u => u.types.length > 0)
      .map(u => {
        if (u.runtime !== 'llama.cpp') return u;
        const detail =
          u.device === 'hexagon' && npuBlock
            ? npuBlock
            : u.device === 'hexagon' && vendor === 'qualcomm' && !htpListed
              ? 'The engine did not open a Hexagon session on this phone.'
              : u.device === 'opencl' && !gpu.supported
                ? gpuVerdictSentence(gpu)
                : undefined;
        return detail ? { ...u, reason: { code: 'no-device', detail } } : u;
      })
  };
  return {
    identity,
    facts,
    engines,
    gpu,
    llamaDevices,
    ...(litert?.npu ? { liteRtNpu: litert.npu } : {}),
    ...(gpuDevice ? { gpuDevice } : {}),
    ...(vendor === 'qualcomm' && hexagonArch(identity.socModel) !== undefined
      ? { hexagonArch: hexagonArch(identity.socModel) }
      : {}),
    ...(identity.os === 'ios' && appleChip(identity.machine) ? { appleChip: appleChip(identity.machine) } : {})
  };
}

/** The speed table the router orders steps by. */
export const RANKING = ENGINE_RANKING_SEED;
