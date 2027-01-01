/**
 * What we learned about phone chips by running llama.cpp on them. Pure: no React Native import, so the
 * Off Grid AI app and any other host can read the same rules (`@ogai/react-native/chips`).
 *
 * Every rule names the phone it came from. A chip that is not listed is not offered an accelerator until
 * it has been checked, because a wrong answer from a fast chip is worse than a right one from the CPU.
 */

/** The Hexagon NPU version of each Snapdragon the text engine (ggml-hexagon) was run on. */
export const HEXAGON_ARCH: Readonly<Record<number, number>> = {
  7675: 73,
  8550: 73,
  8635: 73,
  8650: 75,
  8750: 79,
  8850: 81
};

/** Before v73 the NPU gives wrong answers for text. */
export const MIN_TEXT_NPU_ARCH = 73;
/** From v75 every text model runs on the NPU. v73 has no FP16 in its matrix unit and runs it in 8-bit, so there a model
 *  is offered only once it was checked against the CPU. */
export const ALL_TEXT_MODELS_NPU_ARCH = 75;
/** Checked on v73 (length sweep and KLD against the CPU): LFM3-VL-2B Q4_K_M, on a Nord 5 (SM8635) 5/5, KLD 0.0199, top-1
 *  91.5%, and on a Galaxy S23 Ultra (SM8550) 5/5 (27 Dec 2026). */
const checkedOnV73 = (model = ''): boolean => {
  const name = model.toLowerCase();
  const family = name.search(/lfm-?3/);
  return family >= 0 && name.includes('q4_k_m', family);
};

/** Snapdragon 8 Gen 1 and 8+ Gen 1 (Adreno 730): garbled replies on the GPU that the same phones' CPU got right
 *  (OnePlus 10T, Galaxy S22 Ultra, Test Lab, 26 Dec 2026). Adreno 740 and 750 answer correctly. */
export const SNAPDRAGON_GPU_WRONG_ANSWERS: ReadonlySet<number> = new Set([8450, 8475]);

/** Snapdragon 7 Gen 1: its OpenCL driver crashes building the engine's programs. */
export const SNAPDRAGON_7GEN1 = 7450;

/** Adreno 6xx and older: the driver cannot build the engine's OpenCL programs. It crashed the app on a Galaxy A52s
 *  (642L) and S21 FE (660), and failed on a Galaxy S21 Ultra (660) (Test Lab, 26 Dec 2026). Told by the name the
 *  engine lists ("QUALCOMM Adreno(TM), OpenCL 2.0 Adreno(TM) 642L"); engines up to b13705.8 list no name. */
export const ADRENO_THAT_CANNOT_BUILD = /adreno\(tm\) [1-6]\d\d/i;

/** GPUs whose replies through Vulkan matched the same phone's CPU, by the name their driver gives. A Pixel 10's
 *  PowerVR answered "The capital of France is88888888" without any error; a Galaxy S24's Xclipse 940 was right
 *  (Test Lab, 26 Dec 2026). */
export const VULKAN_GPUS_THAT_ANSWER_RIGHT = /xclipse/i;

/**
 * The device list an NPU load asks llama.rn for. 'CPU' is load-bearing: llama.rn treats a list that matches no
 * registered device as "not provided" and falls back to every GPU, so `['HTP0']` alone on a phone whose Hexagon
 * session did not open put every layer on OpenCL, and the Adreno driver killed the app mid-reply. With 'CPU' in the
 * list the same miss resolves to a CPU-only context, which the caller then reports as a fallback. Naming it costs
 * nothing when the NPU is there: llama.rn never hands the CPU to llama.cpp as a place to put layers.
 */
export const HTP_DEVICES: readonly string[] = ['HTP0', 'CPU'];

/** Phones with this much memory or less never put a model on the GPU: the load aborts, or the screen freezes (Adreno). */
export const GPU_MIN_MEMORY_GB = 6;

export type SocVendor = 'apple' | 'qualcomm' | 'mediatek' | 'tensor' | 'exynos' | 'unknown';

/** What the operating system says about the phone (OgaiDevice native module, or the host's own probe). */
export interface PhoneIdentity {
  os: 'ios' | 'android';
  /** Android Build.SOC_MODEL ('SM8750'), empty before Android 12. */
  socModel?: string;
  /** Android Build.SOC_MANUFACTURER ('QTI'), empty before Android 12. */
  socManufacturer?: string;
  /** Android Build.HARDWARE ('qcom'). */
  hardware?: string;
  /** Android Build.MODEL ('SM-S938B', 'Pixel 9') or the iPhone's model name. */
  model?: string;
  /** iOS hardware identifier ('iPhone17,2'). */
  machine?: string;
  /** iOS version ('26.1') or Android API level. */
  osVersion?: string;
  totalMemoryBytes?: number;
}

/** The Snapdragon number in a SoC model ('SM8750-AC' -> 8750), or undefined for any other chip. */
export function snapdragonNumber(socModel: string | undefined): number | undefined {
  const match = /^SM(\d+)/.exec((socModel ?? '').split('-')[0].toUpperCase());
  return match ? Number.parseInt(match[1], 10) : undefined;
}

/** Which company made the phone's chip. */
export function socVendor(id: PhoneIdentity): SocVendor {
  if (id.os === 'ios') return 'apple';
  const hw = `${id.hardware ?? ''} ${id.socManufacturer ?? ''}`.toLowerCase();
  if (hw.includes('qcom') || hw.includes('qti') || snapdragonNumber(id.socModel) !== undefined) return 'qualcomm';
  if ((id.model ?? '').startsWith('Pixel') || hw.includes('google')) return 'tensor';
  if (hw.includes('mediatek') || /\bmt\d/.test(hw) || /^mt\d/i.test(id.socModel ?? '')) return 'mediatek';
  if (hw.includes('exynos') || hw.includes('samsung')) return 'exynos';
  return 'unknown';
}

/** The Hexagon NPU version of this Snapdragon, when it has been checked. */
export function hexagonArch(socModel: string | undefined): number | undefined {
  const chip = snapdragonNumber(socModel);
  return chip === undefined ? undefined : HEXAGON_ARCH[chip];
}

/** Why this text model may not go to this phone's NPU, or undefined when it may. */
export function textNpuBlock(socModel: string | undefined, model?: string): string | undefined {
  const arch = hexagonArch(socModel);
  if (arch === undefined) return 'This Snapdragon has not been checked on the NPU yet.';
  if (arch < MIN_TEXT_NPU_ARCH)
    return "This phone's NPU gives wrong answers with text models, so they run on the GPU or CPU.";
  if (arch >= ALL_TEXT_MODELS_NPU_ARCH || checkedOnV73(model)) return undefined;
  return "On this phone's NPU only models checked against the CPU run, and this one has not been checked yet, so it runs on the GPU or CPU.";
}

/** One device as llama.rn lists it (getBackendDevicesInfo). */
export interface LlamaDeviceInfo {
  backend?: string;
  type: string;
  deviceName: string;
  description?: string;
  maxMemorySize?: number;
  ops?: number;
}

export type GpuVerdict =
  | { supported: true; device: string }
  | {
      supported: false;
      reason:
        | 'not_android'
        | 'wrong_answers'
        | 'not_enough_memory'
        | 'driver_crash'
        | 'engine_has_no_gpu'
        | 'detection_failed';
    };

/**
 * The GPU chat can run on here, by the name llama.rn lists it under: OpenCL on a Snapdragon, Vulkan on another chip
 * whose GPU was checked. Never Vulkan on a Snapdragon: on an Adreno 735 it was slower than the CPU and lost the
 * device mid-run (OnePlus Nord 5, 26 Dec 2026).
 */
export function gpuVerdict(
  id: PhoneIdentity,
  devices: readonly LlamaDeviceInfo[],
  /** The app compared this GPU with the CPU on this phone, for this model, and it was right. */
  verified = false
): GpuVerdict {
  if (id.os !== 'android') return { supported: false, reason: 'not_android' };
  const chip = snapdragonNumber(id.socModel);
  const snapdragon = socVendor(id) === 'qualcomm';
  if (!verified && chip !== undefined && SNAPDRAGON_GPU_WRONG_ANSWERS.has(chip))
    return { supported: false, reason: 'wrong_answers' };
  if (id.totalMemoryBytes !== undefined && id.totalMemoryBytes / 1024 ** 3 <= GPU_MIN_MEMORY_GB)
    return { supported: false, reason: 'not_enough_memory' };
  if (!devices.length) return { supported: false, reason: 'detection_failed' };
  const gpu = devices.find(d =>
    snapdragon
      ? /opencl/i.test(d.deviceName)
      : /^vulkan/i.test(d.deviceName) && VULKAN_GPUS_THAT_ANSWER_RIGHT.test(d.description ?? '')
  );
  const cannotBuild = chip === SNAPDRAGON_7GEN1 || ADRENO_THAT_CANNOT_BUILD.test(gpu?.description ?? '');
  if (gpu && snapdragon && cannotBuild && !verified) {
    return { supported: false, reason: 'driver_crash' };
  }
  return gpu ? { supported: true, device: gpu.deviceName } : { supported: false, reason: 'engine_has_no_gpu' };
}

/** The GPU verdict in words, for a fallback_from reason. */
export function gpuVerdictSentence(verdict: GpuVerdict): string | undefined {
  if (verdict.supported) return undefined;
  const words: Record<typeof verdict.reason, string> = {
    not_android: 'This phone reaches its GPU through Metal.',
    wrong_answers: 'This GPU (Adreno 730) gives wrong answers, so text stays off it.',
    not_enough_memory: `Phones with ${GPU_MIN_MEMORY_GB} GB or less have too little memory for a model on the GPU.`,
    driver_crash: "This GPU's driver crashes building the engine.",
    engine_has_no_gpu: 'The engine has no checked GPU build for this chip.',
    detection_failed: 'The engine listed no devices.'
  };
  return words[verdict.reason];
}

/** The Apple chip of an iPhone from its hardware identifier ('iPhone17,2' -> 'A18'). */
export function appleChip(machine: string | undefined): 'A14' | 'A15' | 'A16' | 'A17Pro' | 'A18' | 'A19' | undefined {
  const match = /^iPhone(\d+),/.exec(machine ?? '');
  if (!match) return undefined;
  const major = Number.parseInt(match[1], 10);
  if (major >= 18) return 'A19';
  if (major >= 17) return 'A18';
  if (major >= 16) return 'A17Pro';
  if (major >= 15) return 'A16';
  if (major >= 14) return 'A15';
  if (major >= 13) return 'A14';
  return undefined;
}

/** The load settings each llama.cpp device takes on a phone, measured on device. */
export interface LlamaDeviceRow {
  batch: number;
  /** 'auto' lets llama.cpp turn it on where the device runs it. */
  flashAttn: 'on' | 'off' | 'auto';
  /** q8_0 K/V cache; the NPU and OpenCL builds want f16. */
  quantizedKv: boolean;
  /** A full chat may drop its oldest part and go on. OpenCL crashes on the step that moves it up. */
  shifts: boolean;
  /** The same chip draws the screen, which waits for each step (microBatchFor). */
  drawsScreen: boolean;
}

/** The chips llama.cpp runs on in a phone, as the router names them. */
export type LlamaChip = 'cpu' | 'hexagon' | 'opencl' | 'vulkan' | 'metal';

/** What each chip needs. Read it through llamaDeviceRow: the NPU's row depends on the Snapdragon. */
const LLAMA_DEVICE_ROWS: Readonly<Record<LlamaChip, LlamaDeviceRow>> = {
  cpu: { batch: 512, flashAttn: 'auto', quantizedKv: true, shifts: true, drawsScreen: false },
  // The values every release of the Off Grid AI app loaded chat on a Snapdragon NPU with, and its answers were checked
  // with. A chip moves to HEXAGON_BIG_STEP once it was measured there.
  hexagon: { batch: 128, flashAttn: 'off', quantizedKv: false, shifts: false, drawsScreen: false },
  opencl: { batch: 512, flashAttn: 'off', quantizedKv: false, shifts: false, drawsScreen: true },
  vulkan: { batch: 512, flashAttn: 'off', quantizedKv: false, shifts: false, drawsScreen: true },
  metal: { batch: 512, flashAttn: 'auto', quantizedKv: true, shifts: true, drawsScreen: false }
};

/** As the native SDK loads the NPU on b13705. Hexagon v79 (S25 Ultra, 28 Dec 2026) wrote 152 tokens a second with these
 *  and 36 with the usual row. */
const HEXAGON_BIG_STEP: Pick<LlamaDeviceRow, 'batch' | 'flashAttn'> = { batch: 512, flashAttn: 'auto' };
const MEASURED_WITH_BIG_STEP: ReadonlySet<number> = new Set([79]);

/** What a chip needs. An app sends a setting only when the person chose it. `arch`: the Hexagon version (hexagonArch);
 *  a chip nobody measured keeps the usual row. */
export function llamaDeviceRow(chip: LlamaChip, arch?: number): LlamaDeviceRow {
  const row = LLAMA_DEVICE_ROWS[chip];
  return chip === 'hexagon' && arch !== undefined && MEASURED_WITH_BIG_STEP.has(arch)
    ? { ...row, ...HEXAGON_BIG_STEP }
    : row;
}

/** Context tokens x prompt step one Android GPU buffer can hold: without flash attention the attention scores take
 *  that many floats per head, and 32 heads make 1 GB. An Adreno 735 refused 2 GB and ran on the CPU. */
const GPU_ATTENTION_CELLS = 8 * 1024 * 1024;
const SMALLEST_STEP = 32;
/** Llama 3.2 3B Q8_0 whole on an Adreno 735: a step of 1,024 tokens held one frame for about 5 s (Android calls an app
 *  frozen at 5 s), 256 for 2.6 s, 128 for 0.8 s, and the first word came no later (13.9, 12.9, 13.3 s). The step also
 *  sizes the word-score buffer: Gemma's 262,144 words at 1,024 is 1 GB, which that GPU refused. */
const SCREEN_STEP = 128;

/** Tokens a chip works through at once: the batch, or on an Android GPU a step short enough to keep the screen moving,
 *  halved until its buffer fits the GPU at this context. */
export function microBatchFor(chip: LlamaChip, batch: number, context: number): number {
  if (!llamaDeviceRow(chip).drawsScreen) return batch;
  let step = Math.min(batch, SCREEN_STEP);
  while (step * context > GPU_ATTENTION_CELLS && step / 2 >= SMALLEST_STEP) step = Math.floor(step / 2);
  return step;
}

/** The device list and layer count one llama.rn load asks for, to land on a router device. */
export function llamaLoadFor(
  os: 'ios' | 'android',
  device: LlamaChip,
  gpuDeviceName?: string
): { devices?: string[]; n_gpu_layers: number } {
  // Name the CPU alone: with no device list llama.cpp keeps Metal on the model, and llama.rn reports gpu: true.
  if (os === 'ios') return device === 'metal' ? { n_gpu_layers: 99 } : { devices: ['CPU'], n_gpu_layers: 0 };
  if (device === 'hexagon') return { devices: [...HTP_DEVICES], n_gpu_layers: 99 };
  if (device === 'opencl' || device === 'vulkan')
    return { devices: [gpuDeviceName ?? 'GPUOpenCL', 'CPU'], n_gpu_layers: 99 };
  return { devices: ['CPU'], n_gpu_layers: 0 };
}

/** The router device a loaded llama.rn context sits on, from the devices it reports and whether it took the GPU. */
export function landedDevice(
  os: 'ios' | 'android',
  context: { gpu?: boolean; devices?: readonly string[] }
): LlamaChip {
  const devices = (context.devices ?? []).map(d => d.toLowerCase());
  if (os === 'ios') return context.gpu ? 'metal' : 'cpu';
  if (devices.some(d => d.startsWith('htp'))) return 'hexagon';
  // llama.rn says gpu: false when it moved the model to the CPU itself (a GPU it found wrong for this model).
  if (context.gpu === false) return 'cpu';
  if (devices.some(d => d.includes('opencl'))) return 'opencl';
  if (devices.some(d => d.startsWith('vulkan'))) return 'vulkan';
  return 'cpu';
}

/** How llama.rn starts a reason when it moved a model to the CPU itself. */
export const ENGINE_CPU_REASON_PREFIX = /^Ran on the CPU: /;

/**
 * The engine's own reason for moving a model to the CPU, as a sentence to show. A lowercase tag before a colon
 * ("<tag>: this model answers wrongly on the GPU, ...") is dropped so only the sentence remains. Empty when none.
 */
export function engineFallbackSentence(reason: string | undefined): string {
  let s = String(reason ?? '')
    .replace(ENGINE_CPU_REASON_PREFIX, '')
    .trim();
  const tagged = /^[a-z0-9 ]+: (.+)$/.exec(s);
  if (tagged) s = tagged[1].trim();
  if (!s) return '';
  s = s[0].toUpperCase() + s.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** A router device as people say it on a phone: the NPU, the GPU or the CPU. */
export function deviceWord(device: string): string {
  if (device === 'cpu') return 'CPU';
  if (device === 'metal' || device === 'opencl' || device === 'vulkan') return 'GPU';
  if (device === 'unknown') return 'unknown chip';
  return 'NPU';
}

/**
 * Files a phone's GPU and NPU speed up: the NPU repacks Q4_0 and Q8_0 only, and the Adreno kernels are written for
 * Q4_0. A Q4_K_M file loads there and runs at the processor's speed.
 */
const SPED_UP: ReadonlySet<string> = new Set(['Q4_0', 'Q8_0']);
export const phoneChipsSpeedUp = (quant: string | null | undefined): boolean =>
  SPED_UP.has((quant ?? '').toUpperCase());
