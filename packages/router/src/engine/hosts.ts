// OGAI-E hosts: each app's own engine scan, renamed into the router's contract. The scans stay the one source of
// truth for what is installed and usable; this file only maps them, so desktop and phone route the same way.
import type {
  BackendFacts,
  BackendModality,
  BackendPreference,
  BackendReason,
  ModalityPlacement
} from '../backend-policy';
import type {
  DeviceInventory,
  EngineDevice,
  EngineDeviceClass,
  EngineFormat,
  EngineModel,
  EngineRequest,
  EngineRuntime,
  EngineType,
  InventoryDevice,
  RuntimeCapability
} from './contract';
import { backendReasonText } from '../backend-policy';
import { onnxEngineDevices } from './ladder';

/** A runtime/device pair the host knows about but cannot use, with the reason. */
export interface UnavailablePair {
  runtime: EngineRuntime;
  device: EngineDevice;
  /** The jobs this device cannot do on this runtime: one runtime may run a job on a device it refuses for another. */
  types: EngineType[];
  reason: BackendReason | { code: string; detail?: string };
}

export interface HostEngines {
  inventory: DeviceInventory;
  capabilities: RuntimeCapability[];
  unavailable: UnavailablePair[];
}

type Reason = UnavailablePair['reason'] | undefined;
type Slot = { types: Set<EngineType>; formats: Set<EngineFormat>; devices: Map<EngineDevice, Reason> };

/** One row per (type, runtime, format) with the devices it can use (undefined) or not (a reason). */
interface Offer {
  type: EngineType;
  runtime: EngineRuntime;
  format: EngineFormat;
  devices: Map<EngineDevice, Reason>;
}

function collect(offers: readonly Offer[], deviceClass: (usable: Set<EngineDevice>) => EngineDeviceClass): HostEngines {
  // Types share a row only when they can use the same devices: Mac embeddings must not inherit voice's Core ML,
  // and one recipe's usable CUDA must not cover another's unsupported CUDA (Lemonade llamacpp vs sd-cpp).
  const byRuntime = new Map<string, Slot & { runtime: EngineRuntime }>();
  for (const offer of offers) {
    const usableHere = [...offer.devices].filter(([, reason]) => !reason).map(([device]) => device);
    const key = `${offer.runtime}|${usableHere.sort((a, b) => a.localeCompare(b)).join(',')}`;
    const slot = byRuntime.get(key) ?? {
      runtime: offer.runtime,
      types: new Set(),
      formats: new Set(),
      devices: new Map()
    };
    slot.types.add(offer.type);
    slot.formats.add(offer.format);
    for (const [device, reason] of offer.devices) {
      if (!slot.devices.has(device) || !reason) slot.devices.set(device, reason);
    }
    byRuntime.set(key, slot);
  }
  const capabilities: RuntimeCapability[] = [];
  const unavailable: UnavailablePair[] = [];
  const usable = new Set<EngineDevice>();
  for (const slot of byRuntime.values()) {
    const { runtime } = slot;
    const devices: EngineDevice[] = [];
    for (const [device, reason] of slot.devices) {
      if (reason) {
        const types = [...slot.types];
        if (!unavailable.some(u => u.runtime === runtime && u.device === device && u.types.join() === types.join()))
          unavailable.push({ runtime, device, types, reason });
      } else {
        devices.push(device);
        usable.add(device);
      }
    }
    capabilities.push({ runtime, types: [...slot.types], formats: [...slot.formats], devices });
  }
  const devices: InventoryDevice[] = [...usable].map(device => ({ device, usable: true }));
  return { inventory: { deviceClass: deviceClass(usable), devices }, capabilities, unavailable };
}

// ─── Desktop ─────────────────────────────────────────────────────────────────

/** The types the desktop runs today, the existing path that serves each, and its file format. */
export const DESKTOP_ENGINE_TYPES = {
  chat: { modality: 'llm', runtime: 'llama.cpp', format: 'gguf' },
  embed: { modality: 'embeddings', runtime: 'onnxruntime', format: 'onnx' },
  image: { modality: 'image', runtime: 'sd.cpp', format: 'gguf' },
  // Video runs on the image engine (stable-diffusion.cpp), as its own long-running job.
  video: { modality: 'video', runtime: 'sd.cpp', format: 'gguf' },
  stt: { modality: 'stt', runtime: 'whisper.cpp', format: 'ggml' },
  tts: { modality: 'tts', runtime: 'onnxruntime', format: 'onnx' },
  rerank: { modality: 'embeddings', runtime: 'onnxruntime', format: 'onnx' }
} as const satisfies Partial<
  Record<EngineType, { modality: BackendModality; runtime: EngineRuntime; format: EngineFormat }>
>;
export type DesktopEngineType = keyof typeof DESKTOP_ENGINE_TYPES;

export function isDesktopEngineType(value: unknown): value is DesktopEngineType {
  return typeof value === 'string' && Object.hasOwn(DESKTOP_ENGINE_TYPES, value);
}

/** Native engines (llama.cpp, sd.cpp, whisper.cpp): one device per binary the scan found. */
function nativeDevices(facts: BackendFacts, modality: BackendModality): Map<EngineDevice, Reason> {
  const devices = new Map<EngineDevice, Reason>();
  const demoted = facts.demoted[modality] ?? [];
  for (const candidate of facts.engines[modality] ?? []) {
    const device = candidate.backend as EngineDevice;
    // A build that failed this session is not offered again, and says why; a build that failed its probe
    // says so too. Neither is a missing device.
    const reason: Reason = demoted.includes(candidate.backend)
      ? { code: 'failed-this-session', detail: `The ${candidate.backend} build stopped working this session.` }
      : candidate.usable
        ? undefined
        : (candidate.reason ?? { code: 'probe-failed', detail: `The ${candidate.backend} build did not start.` });
    if (!reason) devices.set(device, undefined);
    else if (!devices.has(device)) devices.set(device, reason);
  }
  // An NVIDIA PC whose CUDA engines come in the speed-up download names CUDA with that reason until it lands,
  // so the reply can say why the work ran elsewhere.
  if (
    PACK_MODALITIES.has(modality) &&
    facts.nvidiaDriver &&
    facts.pack.offered &&
    !facts.pack.installed &&
    !devices.has('cuda')
  ) {
    devices.set('cuda', { code: 'needs-pack' });
  }
  return devices;
}

/** The native engines the NVIDIA speed-up download carries: llama.cpp, stable-diffusion.cpp and whisper.cpp builds. */
const PACK_MODALITIES: ReadonlySet<BackendModality> = new Set(['llm', 'image', 'video', 'stt']);

/** ONNX Runtime (embeddings, kokoro voice): the ladder's own device policy, plus CUDA kept with its reason when absent. */
function onnxDevices(facts: BackendFacts, modality: BackendModality): Map<EngineDevice, Reason> {
  const devices = new Map<EngineDevice, Reason>(onnxEngineDevices(modality, facts).map(device => [device, undefined]));
  if ((facts.platform === 'linux' || facts.platform === 'win32') && !devices.has('cuda')) {
    // The speed-up download carries ONNX's CUDA too, but only an NVIDIA PC it is offered to is waiting for it.
    const waits = facts.onnxCuda.reason?.code !== 'needs-pack' || (facts.nvidiaDriver && facts.pack.offered);
    devices.set('cuda', (waits && facts.onnxCuda.reason) || { code: 'no-device' });
  }
  // A Windows arm64 build names the Snapdragon NPU even when it cannot use it, with the reason.
  if (modality === 'embeddings' && facts.onnxQnn && !devices.has('hexagon')) {
    devices.set('hexagon', facts.onnxQnn.reason ?? { code: 'no-device' });
  }
  return devices;
}

/** The router's view of a desktop, from the desktop's engine scan (BackendFacts). */
export function desktopEngines(facts: BackendFacts): HostEngines {
  const offers: Offer[] = (
    Object.entries(DESKTOP_ENGINE_TYPES) as [DesktopEngineType, (typeof DESKTOP_ENGINE_TYPES)[DesktopEngineType]][]
  ).map(([type, entry]) => ({
    type,
    runtime: entry.runtime,
    format: entry.format,
    devices: entry.runtime === 'onnxruntime' ? onnxDevices(facts, entry.modality) : nativeDevices(facts, entry.modality)
  }));
  return collect(offers, usable => {
    if (facts.platform === 'darwin' && facts.arch === 'arm64') return 'mac-apple-silicon';
    // An NVIDIA GPU names the class even before its CUDA engines arrive: the hardware, not what is installed yet.
    if (usable.has('cuda') || facts.nvidiaDriver) return 'nvidia-pc';
    if (usable.has('vulkan') || usable.has('directml')) return 'amd-intel-gpu-pc';
    return 'x86-cpu';
  });
}

// ─── Lemonade (second desktop host) ─────────────────────────────────────────

/** The part of Lemonade's GET /api/v1/system-info the router reads: each recipe's backends and their state. */
export interface LemonadeSystemInfo {
  'OS Version'?: string;
  recipes?: Record<
    string,
    { default_backend?: string; backends?: Record<string, { state?: string; message?: string }> }
  >;
  /** Lemonade's GET /internal/config: a recipe set to one backend (e.g. sdcpp.backend "vulkan") runs only there. */
  config?: Record<string, unknown>;
}

/** The backend Lemonade's config pins a recipe to, or undefined for "auto". */
function lemonadeConfigured(info: LemonadeSystemInfo, recipe: string): string | undefined {
  const section = info.config?.[recipe.replace('-', '')];
  const backend = section && typeof section === 'object' ? (section as { backend?: unknown }).backend : undefined;
  return typeof backend === 'string' && backend !== 'auto' ? backend : undefined;
}

/** Lemonade recipes and the types each serves. `core` marks the engines built on our one core: only those
 *  were measured against the app's own engines (API_FIRST), so only those may lead. */
export const LEMONADE_RECIPES: Readonly<
  Record<string, { types: readonly EngineType[]; format: EngineFormat; core?: true }>
> = {
  llamacpp: { types: ['chat', 'embed', 'rerank', 'label', 'stt', 'tts'], format: 'gguf', core: true },
  'sd-cpp': { types: ['image', 'video'], format: 'gguf', core: true },
  whispercpp: { types: ['stt'], format: 'ggml', core: true },
  kokoro: { types: ['tts'], format: 'onnx' },
  onnxruntime: { types: ['chat', 'embed', 'rerank', 'ocr', 'tts'], format: 'onnx' },
  executorch: { types: ['tts'], format: 'pte' },
  mlx: { types: ['chat'], format: 'mlx' },
  anemll: { types: ['chat'], format: 'mlpackage' },
  litert: { types: ['chat'], format: 'litertlm' }
};
const LEMONADE_DEVICES: Readonly<Record<string, EngineDevice>> = {
  cpu: 'cpu',
  cuda: 'cuda',
  vulkan: 'vulkan',
  rocm: 'rocm',
  metal: 'metal',
  ane: 'ane',
  'intel-npu': 'intel-npu',
  opencl: 'opencl',
  directml: 'directml',
  webgpu: 'webgpu',
  hexagon: 'hexagon'
};

/** Whether a recipe set to run on one backend can still be loaded on another when a request asks for it: the
 *  Mac speech program is one build that does its listening on the graphics chip or on the Neural Engine. */
function loadsOnRequest(recipe: string, configured: string, backend: string): boolean {
  return recipe === 'whispercpp' && configured === 'metal' && backend === 'ane';
}

/** The chip behind a backend's name. LiteRT says only "gpu": that is Metal on a Mac, WebGPU elsewhere. */
export function lemonadeDevice(backend: string, onMac: boolean): EngineDevice | undefined {
  if (backend === 'gpu') return onMac ? 'metal' : 'webgpu';
  return LEMONADE_DEVICES[backend];
}

/** Whether this recipe's models may lead the app's own engines. */
export function lemonadeRecipeLeads(recipe: string | undefined): boolean {
  return Boolean(recipe && LEMONADE_RECIPES[recipe]?.core);
}

/**
 * Lemonade as runtime "lemonade": its own probe decides usable (state installed) or not, with its message.
 * `only` is the recipe of the model asked for, when known: the devices of the other recipes are not its devices.
 */
export function lemonadeEngines(info: LemonadeSystemInfo, only?: string): HostEngines {
  const recipes = Object.entries(LEMONADE_RECIPES).filter(([recipe]) => !only || recipe === only);
  const offers: Offer[] = recipes.flatMap(([recipe, { types, format }]) => {
    const devices = new Map<EngineDevice, Reason>();
    const configured = lemonadeConfigured(info, recipe);
    for (const [backend, state] of Object.entries(info.recipes?.[recipe]?.backends ?? {})) {
      const device = lemonadeDevice(backend, /mac/i.test(info['OS Version'] ?? ''));
      if (!device) continue;
      const reason: Reason =
        state.state !== 'installed'
          ? { code: `lemonade-${state.state ?? 'unknown'}`, detail: state.message || undefined }
          : configured && configured !== backend && !loadsOnRequest(recipe, configured, backend)
            ? { code: 'lemonade-config', detail: `Lemonade runs ${recipe} on ${configured}` }
            : undefined;
      devices.set(device, reason);
    }
    return types.map((type): Offer => ({ type, runtime: 'lemonade', format, devices }));
  });
  return collect(offers, () => 'x86-cpu');
}

/**
 * Where the one API leads: types measured side by side in the real app, on that device, as at least as good
 * as the engines they replace. A type joins only with that result. Chat and pictures stay with the app's own
 * launcher, which runs the same core: a second copy of a big model is never loaded.
 */
const API_FIRST: Partial<Record<EngineDevice, readonly EngineType[]>> = {
  cuda: ['embed', 'rerank', 'stt', 'tts'],
  // Search ties with the app's engine here. Voice is slower on a sentence it has not spoken before.
  vulkan: ['embed', 'rerank', 'stt'],
  // Dictation takes under half the time; search is within 10 ms. Voice ties on a free chip, but while a video
  // renders on it a sentence takes 15 s, against .5 s on the app's engine, which leaves that chip alone.
  metal: ['embed', 'rerank', 'stt'],
  // No graphics card: search ties, dictation takes half the time, and on Windows voice takes .5 s, not 8.
  cpu: ['embed', 'rerank', 'stt', 'tts']
};

/** Whether our own API is the measured best for this type on this device. */
export function apiFirst(type: EngineType, device: EngineDevice): boolean {
  return API_FIRST[device]?.includes(type) ?? false;
}

/** Whether our own API leads this request: a named model, on a device it is measured on and the person allows. */
function apiLeads(req: EngineRequest, api: HostEngines): boolean {
  const wanted = req.device ?? req.provider?.prefer_devices?.[0];
  const leads = (device: EngineDevice) => (!wanted || wanted === device) && apiFirst(req.type, device);
  return Boolean(req.model) && api.capabilities.some(c => c.types.includes(req.type) && c.devices.some(leads));
}

/**
 * Our own engines first: an unpinned request with no provider.order tries the first host's runtimes before
 * a second host's. `api` is our own API started by the app: it leads where it is measured as good, and
 * the app's engines are its fallback. Someone else's Lemonade is never passed here, so it stays last.
 */
export function ownEnginesFirst(req: EngineRequest, own: HostEngines, api?: HostEngines): EngineRequest {
  if (req.engine || req.provider?.order?.length) return req;
  const order = [...new Set(own.capabilities.map(c => c.runtime))];
  if (api && apiLeads(req, api)) order.unshift('lemonade');
  return { ...req, provider: { ...req.provider, order } };
}

/** Two hosts as one machine: the first host's device class; every runtime and every reason kept. */
export function mergeHosts(first: HostEngines, second: HostEngines): HostEngines {
  const devices = new Map(first.inventory.devices.map(d => [d.device, d]));
  for (const d of second.inventory.devices) if (!devices.has(d.device)) devices.set(d.device, d);
  return {
    inventory: { deviceClass: first.inventory.deviceClass, devices: [...devices.values()] },
    capabilities: [...first.capabilities, ...second.capabilities],
    unavailable: [...first.unavailable, ...second.unavailable]
  };
}

// ─── Phone ───────────────────────────────────────────────────────────────────

export type PhoneSocVendor = 'apple' | 'qualcomm' | 'mediatek' | 'tensor' | 'exynos' | 'unknown';

/** What the phone app knows about itself (hardwareService + its placement decisions). */
export interface PhoneFacts {
  os: 'ios' | 'android';
  vendor: PhoneSocVendor;
  /** Qualcomm phones with a QNN-ready Hexagon NPU. */
  hexagon: boolean;
  /** Adreno OpenCL works (llama.cpp GPU on Android). */
  opencl: boolean;
  /** llama.cpp runs on this phone's GPU through Vulkan (a checked GPU on a phone that is not a Snapdragon). */
  vulkan?: boolean;
  /** A Google Tensor NPU that LiteRT-LM can run Tensor-compiled models on (the app ships the dispatch
   *  library and the phone passed its checks). Left out: not known yet, treated as no. */
  tensorTpu?: boolean;
  /** Why that NPU can't be used though the phone has one (an old driver), in words. */
  tensorTpuBlocked?: string;
  /** The chip generation, when known (e.g. 'tensor-g6' on a Pixel 11): picks speed rows measured on that chip. */
  chip?: string;
  /** The placements Fastest settings decided, with their documented exceptions (video on Adreno...). */
  placements?: readonly ModalityPlacement[];
}

const PHONE_CLASS: Record<PhoneSocVendor, EngineDeviceClass> = {
  apple: 'iphone',
  qualcomm: 'snapdragon-phone',
  mediatek: 'mediatek-phone',
  tensor: 'pixel-tensor',
  exynos: 'exynos-phone',
  unknown: 'snapdragon-phone'
};

const NOT_SHIPPED = (detail: string): Reason => ({ code: 'not-installed', detail });

const m = (entries: [EngineDevice, Reason][]): Map<EngineDevice, Reason> => new Map(entries);
const NO_HEXAGON: Reason = { code: 'no-device', detail: 'No QNN-ready Hexagon NPU on this phone.' };

function phoneLlamaDevices(facts: PhoneFacts): Map<EngineDevice, Reason> {
  if (facts.os === 'ios')
    return m([
      ['metal', undefined],
      ['cpu', undefined]
    ]);
  return m([
    ['opencl', facts.opencl ? undefined : { code: 'no-device', detail: 'No Adreno OpenCL on this phone.' }],
    ...(facts.vulkan ? [['vulkan', undefined] as [EngineDevice, Reason]] : []),
    ['hexagon', facts.hexagon ? undefined : NO_HEXAGON],
    ['cpu', undefined]
  ]);
}

/** Video keeps the documented exception: where the app placed it on the CPU with a reason, the GPUs carry that reason. */
function phoneVideoDevices(facts: PhoneFacts): Map<EngineDevice, Reason> {
  if (facts.os === 'ios') return m([['metal', undefined]]);
  const video = facts.placements?.find(p => p.modality === 'video');
  if (video?.place === 'cpu' && video.reason) {
    const reason: Reason = { code: 'no-device', detail: video.reason };
    return m([
      ['vulkan', reason],
      ['opencl', reason],
      ['cpu', undefined]
    ]);
  }
  return m([
    ['vulkan', undefined],
    ['cpu', undefined]
  ]);
}

function phoneLiteRtDevices(facts: PhoneFacts): Map<EngineDevice, Reason> {
  const devices = m([
    [facts.os === 'ios' ? 'metal' : 'opencl', undefined],
    ['cpu', undefined]
  ]);
  const npu: EngineDevice | undefined =
    facts.vendor === 'tensor' ? 'tensor-tpu' : facts.vendor === 'mediatek' ? 'mediatek-apu' : undefined;
  if (npu === 'tensor-tpu' && facts.tensorTpu) devices.set(npu, undefined);
  else if (npu === 'tensor-tpu' && facts.tensorTpuBlocked)
    devices.set(npu, { code: 'driver-too-old', detail: facts.tensorTpuBlocked });
  else if (npu)
    devices.set(npu, NOT_SHIPPED('Needs a model compiled for this NPU ahead of time; none is in the catalog yet.'));
  return devices;
}

/** The router's view of a phone, from what the app ships and what the phone reports. */
export function phoneEngines(facts: PhoneFacts): HostEngines {
  const ios = facts.os === 'ios';
  const llama = phoneLlamaDevices(facts);
  const offers: Offer[] = [
    { type: 'chat', runtime: 'llama.cpp', format: 'gguf', devices: llama },
    { type: 'embed', runtime: 'llama.cpp', format: 'gguf', devices: llama },
    { type: 'rerank', runtime: 'llama.cpp', format: 'gguf', devices: m([['cpu', undefined]]) },
    { type: 'chat', runtime: 'litert-lm', format: 'litertlm', devices: phoneLiteRtDevices(facts) },
    // Pictures on Adreno stay on the CPU: its Vulkan driver crashes in the image model.
    {
      type: 'image',
      runtime: 'sd.cpp',
      format: 'gguf',
      devices: ios
        ? m([
            ['metal', undefined],
            ['cpu', undefined]
          ])
        : facts.vendor === 'qualcomm'
          ? m([['cpu', undefined]])
          : m([
              ['vulkan', undefined],
              ['cpu', undefined]
            ])
    },
    { type: 'video', runtime: 'sd.cpp', format: 'gguf', devices: phoneVideoDevices(facts) },
    {
      type: 'stt',
      runtime: 'whisper.cpp',
      format: 'ggml',
      devices: ios
        ? m([
            ['metal', undefined],
            ['cpu', undefined]
          ])
        : m([['cpu', undefined]])
    },
    { type: 'tts', runtime: 'executorch', format: 'pte', devices: m([['cpu', undefined]]) },
    ...(ios
      ? [
          {
            type: 'image',
            runtime: 'coreml',
            format: 'mlpackage',
            devices: m([
              ['ane', undefined],
              ['metal', undefined]
            ])
          } satisfies Offer
        ]
      : [
          // MNN asks for OpenCL (Adreno or Mali) when the app's useOpenCL is on, else runs on the CPU.
          {
            type: 'image',
            runtime: 'mnn',
            format: 'mnn',
            devices: m([
              ['cpu', undefined],
              ['opencl', undefined]
            ])
          } satisfies Offer,
          {
            type: 'image',
            runtime: 'qnn',
            format: 'qnn-bin',
            devices: m([['hexagon', facts.hexagon ? undefined : NO_HEXAGON]])
          } satisfies Offer
        ])
  ];
  const host = collect(offers, () => PHONE_CLASS[facts.vendor]);
  return facts.chip ? { ...host, inventory: { ...host.inventory, chip: facts.chip } } : host;
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

/** The model as the router sees it, when the host does not know its file size (no "too big" check then). */
export function unsizedModel(type: EngineType, id: string, format: EngineFormat): EngineModel {
  return { id, types: [type], files: [{ format, bytes: 0 }] };
}

const PREFERENCE_DEVICES: readonly EngineDevice[] = [
  'cuda',
  'vulkan',
  'metal',
  'intel-npu',
  'hexagon',
  'webgpu',
  'directml',
  'cpu'
];

/** The desktop backend setting that makes a native ladder start on this device. */
export function backendPreferenceFor(device: EngineDevice): BackendPreference | undefined {
  return PREFERENCE_DEVICES.includes(device) ? (device as BackendPreference) : undefined;
}

/** What a host's request log calls a backend ('CUDA', 'Vulkan', 'CPU', 'directml', 'NPU'...) as a router device. */
const REPORTED: readonly [readonly string[], EngineDevice][] = [
  [['cuda'], 'cuda'],
  [['vulkan'], 'vulkan'],
  [['metal', 'mtl'], 'metal'],
  [['opencl', 'adreno'], 'opencl'],
  [['htp', 'hexagon', 'qnn'], 'hexagon'],
  [['directml', 'dml'], 'directml'],
  [['webgpu'], 'webgpu'],
  // Core ML's own GPU count ("Core ML GPU") is the graphics chip, never the Neural Engine.
  [['core ml gpu', 'coreml gpu'], 'metal'],
  // The desktop voice labels its Core ML run 'Core ML' (providerLabel), with a space.
  [['coreml', 'core ml', 'ane'], 'ane'],
  // The desktop's OpenVINO build of llama.cpp on the NPU reports 'Intel NPU'.
  [['intel npu', 'openvino npu'], 'intel-npu'],
  [['cpu', 'blas'], 'cpu']
];

export function reportedDevice(backend: string | undefined): EngineDevice | undefined {
  // "Vulkan, planned CUDA" (a reply label) names where it ran first; the plan after it is not where it ran.
  const value = (backend?.toLowerCase() ?? '').split(', planned')[0];
  // "Vulkan build; device unknown" names the build, not where it ran: claim nothing.
  if (value.includes('device unknown')) return undefined;
  return REPORTED.find(([words]) => words.some(word => value.includes(word)))?.[1];
}

const REPORTED_RUNTIMES: readonly [string, EngineRuntime][] = [
  ['executorch', 'executorch'],
  ['onnx', 'onnxruntime'],
  ['litert', 'litert-lm'],
  ['coreml', 'coreml'],
  ['qnn', 'qnn'],
  ['mnn', 'mnn']
];

/** The runtime a host's log names ('CPU (ExecuTorch)', 'onnxruntime'...), else the planned one. */
export function reportedRuntime(backend: string | undefined, planned: EngineRuntime): EngineRuntime {
  const value = backend?.toLowerCase() ?? '';
  return REPORTED_RUNTIMES.find(([word]) => value.includes(word))?.[1] ?? planned;
}

/** Where one request ran, against where the router planned it. A move is always named, never silent. */
export interface EngineRanOn {
  runtime: EngineRuntime;
  device: EngineDevice | 'unknown';
  backend_reported?: string;
  /** The installed engine that did the work ('ogai-vulkan-b13705-ogai4'), or 'app' for one the app shipped with. */
  build?: string;
  planned: { runtime: EngineRuntime; device: EngineDevice };
  fallback_from: { runtime: EngineRuntime; device: EngineDevice; reason: string }[];
  /** The part of this reply's heavy steps the processor ran, 0 to 1. Absent when the engine does not count them. */
  processor_share?: number;
  /** Time this request waited in a scheduler's queue before an engine took it, in milliseconds. */
  queued_ms?: number;
  /** The engine slot that ran it, when the engine serves several requests at once. */
  slot?: number;
}

/** One device as an engine lists it, with the heavy steps it has run since the engine started. */
export interface DeviceSteps {
  deviceName: string;
  /** 'cpu', 'gpu', 'igpu' or 'accel' (a processor library such as Apple's Accelerate). */
  type: string;
  ops?: number;
}

/**
 * The part of one reply's heavy steps the processor ran, from the counts read before and after it. A GPU or NPU
 * hands the processor each step its driver can't build, so the device a model loaded on does not say this.
 * Undefined when the engine does not count steps, or counted none.
 */
export function processorShare(before: readonly DeviceSteps[], after: readonly DeviceSteps[]): number | undefined {
  let processor = 0;
  let total = 0;
  for (const device of after) {
    const start = before.find(({ deviceName }) => deviceName === device.deviceName)?.ops;
    if (device.ops === undefined || start === undefined) return undefined;
    const steps = Math.max(0, device.ops - start);
    total += steps;
    if (device.type === 'cpu' || device.type === 'accel') processor += steps;
  }
  return total > 0 ? processor / total : undefined;
}

/** Build the ran-on record from the planned step and the backend the host's log reported. */
export function engineRanOn(
  planned: { runtime: EngineRuntime; device: EngineDevice },
  reported: string | undefined,
  device: EngineDevice | undefined = reportedDevice(reported),
  /** The engine the host logged by name (a request log's metrics.engine), when it has one. */
  engine?: string,
  /** Why an earlier build of the same engine did not do the work, when the next one on the same chip did. */
  takeover?: string,
  build?: string
): EngineRanOn {
  const ran = device ?? 'unknown';
  const runtime = reportedRuntime(engine ?? reported, planned.runtime);
  const moved = ran !== 'unknown' && (ran !== planned.device || runtime !== planned.runtime);
  return {
    runtime,
    device: ran,
    ...(reported ? { backend_reported: reported } : {}),
    ...(build ? { build } : {}),
    planned: { runtime: planned.runtime, device: planned.device },
    fallback_from:
      moved || takeover
        ? [
            {
              ...planned,
              reason: takeover ?? `${planned.runtime} on ${planned.device} did not take the work; the next step ran it`
            }
          ]
        : []
  };
}

const PHONE_NPU: Record<PhoneSocVendor, EngineDevice | undefined> = {
  apple: 'ane',
  qualcomm: 'hexagon',
  tensor: 'tensor-tpu',
  mediatek: 'mediatek-apu',
  exynos: 'samsung-npu',
  unknown: undefined
};

/** A phone engine's own words ('gpu', 'npu', 'OPENCL', 'HTP', 'Metal') as a router device on this phone. */
export function phoneReportedDevice(
  facts: Pick<PhoneFacts, 'os' | 'vendor'>,
  backend: string | undefined
): EngineDevice | undefined {
  const value = backend?.trim().toLowerCase() ?? '';
  if (value === 'gpu') return facts.os === 'ios' ? 'metal' : 'opencl';
  if (value === 'npu') return PHONE_NPU[facts.vendor];
  return reportedDevice(backend);
}

// ─── Chip families in a request ───────────────────────────────────────────────

const FAMILIES: Readonly<Record<'npu' | 'gpu', readonly EngineDevice[]>> = {
  npu: ['intel-npu', 'amd-npu', 'ane', 'hexagon', 'tensor-tpu', 'mediatek-apu', 'samsung-npu', 'edgetpu'],
  gpu: ['cuda', 'metal', 'rocm', 'vulkan', 'sycl', 'opencl', 'directml', 'webgpu']
};

/** A request that named a kind of chip ("npu", "gpu"), read for this machine: the chip it wants, and the request
 *  with that chip as a preference. A kind is not a pin: the work runs there when it can, elsewhere when it cannot,
 *  and the reply says why (`missedChip`). A request that names a device is returned as it came. */
export function readChipFamily(
  request: EngineRequest,
  engines: Pick<HostEngines, 'inventory' | 'unavailable'>
): { request: EngineRequest; family?: { word: 'npu' | 'gpu'; device?: EngineDevice } } {
  const word = request.device as string | undefined;
  if (word !== 'npu' && word !== 'gpu') return { request };
  const known = new Set<EngineDevice>([
    ...engines.inventory.devices.filter(d => d.usable).map(d => d.device),
    ...engines.unavailable.map(u => u.device)
  ]);
  const device = FAMILIES[word].find(d => known.has(d));
  const { device: _word, ...rest } = request;
  const provider = { ...request.provider, allow_fallbacks: true, ...(device ? { prefer_devices: [device] } : {}) };
  return { request: { ...rest, provider }, family: { word, ...(device ? { device } : {}) } };
}

/** Why a request that asked for a kind of chip did not get it, as a fallback_from entry; undefined when it did. */
export function missedChip(
  family: { word: 'npu' | 'gpu'; device?: EngineDevice },
  type: EngineType,
  ran: { runtime: EngineRuntime; device: EngineDevice },
  engines: Pick<HostEngines, 'unavailable'>
): EngineRanOn['fallback_from'][number] | undefined {
  if (family.device === ran.device) return undefined;
  const kind = family.word === 'npu' ? 'NPU' : 'GPU';
  const pair = family.device && engines.unavailable.find(u => u.device === family.device && u.types.includes(type));
  const reason = !pair
    ? family.device
      ? `Nothing runs ${type} on the ${family.device} here.`
      : `This computer has no ${kind} engine for ${type}.`
    : 'detail' in pair.reason && pair.reason.detail
      ? pair.reason.detail
      : (KNOWN_REASON_CODES as readonly string[]).includes(pair.reason.code)
        ? backendReasonText(pair.reason as BackendReason)
        : pair.reason.code;
  return { runtime: pair ? pair.runtime : ran.runtime, device: family.device ?? ran.device, reason };
}

/** A faster engine this machine could run once the person fixes something (the speed-up download, a newer driver),
 *  as a fallback_from entry for a request that named no device; undefined when the work ran on it or none waits. */
export function missedEngine(
  type: EngineType,
  ran: { runtime: EngineRuntime; device: EngineDevice },
  engines: Pick<HostEngines, 'unavailable'>
): EngineRanOn['fallback_from'][number] | undefined {
  const pair = engines.unavailable.find(
    u =>
      u.runtime === ran.runtime &&
      u.types.includes(type) &&
      u.device !== ran.device &&
      FIXABLE_CODES.includes(u.reason.code as (typeof FIXABLE_CODES)[number])
  );
  if (!pair) return undefined;
  const reason =
    'detail' in pair.reason && pair.reason.detail
      ? pair.reason.detail
      : backendReasonText(pair.reason as BackendReason);
  return { runtime: pair.runtime, device: pair.device, reason };
}

// Each names a faster engine that is there but not in use: one the person can unlock, or one not yet checked or failing.
const FIXABLE_CODES = ['needs-pack', 'driver-too-old', 'not-verified', 'probe-failed'] as const;

const KNOWN_REASON_CODES = [
  'needs-pack',
  'driver-too-old',
  'no-device',
  'not-installed',
  'failed-this-session',
  'probe-failed',
  'not-verified'
] as const;
