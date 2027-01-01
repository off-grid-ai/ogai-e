import type { EngineDevice } from './engine/contract';
import { routeBackendLadder } from './engine/ladder';
export const BACKEND_MODALITIES = [
  'llm',
  'image',
  'video',
  'stt',
  'tts',
  'grounding',
  'decision',
  'embeddings'
] as const;
export type BackendModality = (typeof BACKEND_MODALITIES)[number];
/** Where a modality runs, as people see it, after Fastest settings chose for this device. */
export interface ModalityPlacement {
  modality: BackendModality;
  place: 'npu' | 'gpu' | 'cpu';
  /** The host's engine (llama.cpp, sd.cpp, ONNX Runtime, ...). */
  engine: string;
  /** Why this place, when it is not the fastest one on paper (a fault, a documented exception). */
  reason?: string;
}
/** 'hexagon': ONNX Runtime with Qualcomm's QNN plugin, on the Hexagon NPU of a Windows arm64 PC (search and re-ranking only). */
export type BackendPreference =
  'auto' | 'cuda' | 'vulkan' | 'metal' | 'intel-npu' | 'hexagon' | 'webgpu' | 'directml' | 'cpu';
export type BackendPreferences = Record<BackendModality, BackendPreference>;
/** What an engine folder was built for. */
/** 'intel-npu': llama.cpp's OpenVINO build, run on the Intel NPU (GGML_OPENVINO_DEVICE=NPU). */
export type NativeBackend = 'cuda' | 'vulkan' | 'metal' | 'intel-npu' | 'cpu';
export type OnnxDevice = 'cuda' | 'dml' | 'webgpu' | 'coreml' | 'qnn' | 'cpu';
export type BackendReasonCode =
  | 'needs-pack'
  | 'driver-too-old'
  | 'no-device'
  | 'not-installed'
  | 'failed-this-session'
  | 'probe-failed'
  | 'not-verified';
export interface BackendReason {
  code: BackendReasonCode;
  have?: string;
  need?: string;
  /** Whose driver is too old, when it is not NVIDIA's (the Intel NPU). */
  driver?: string;
}
export interface EngineCandidate {
  id: string;
  backend: NativeBackend;
  usable: boolean;
  reason?: BackendReason;
}
export interface BackendFacts {
  platform: string;
  arch: string;
  engines: Partial<Record<BackendModality, EngineCandidate[]>>;
  nvidiaDriver: string | null;
  pack: { offered: boolean; installed: boolean };
  onnxCuda: { usable: boolean; reason?: BackendReason };
  /** The Hexagon NPU through ONNX Runtime's QNN plugin: only on a Windows arm64 build that carries it. */
  onnxQnn?: { usable: boolean; reason?: BackendReason };
  /** The chips the ONNX engine here was built for (`onnxChipsHere`). Without it, the usual ones for the platform. */
  onnxChips?: readonly EngineDevice[];
  demoted: Partial<Record<BackendModality, NativeBackend[]>>;
}
export interface BackendStep {
  engine: string;
  backend: NativeBackend | OnnxDevice;
  cpuOnly: boolean;
  reason?: BackendReason;
}
export interface BackendChoice {
  value: BackendPreference;
  available: boolean;
  reason?: BackendReason;
}
export const NVIDIA_DRIVER_FLOORS: {
  cuda12: Record<'win32' | 'linux', string>;
  cuda13: Record<'win32' | 'linux', string>;
} = {
  cuda12: { win32: '528.33', linux: '525.60.13' },
  cuda13: { win32: '580.00', linux: '580.00' }
};
/** The oldest Windows Intel NPU driver the OpenVINO build of llama.cpp is offered on. OpenVINO's 2026.4 release
 *  notes (known issue CVS-233822) name crashes on older NPU drivers and say to update to 32.0.100.5540 or later. */
export const INTEL_NPU_DRIVER_FLOOR = '32.0.100.5540';
export function compareDriverVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) {
      return Math.sign(difference);
    }
  }
  return 0;
}
export function nvidiaDriverMeets(version: string | null, floor: string): boolean {
  return version !== null && compareDriverVersions(version, floor) >= 0;
}
/** Whether a driver is known to be too old. One that does not say its version is not: the engine's own list of cards
 *  decides then. */
export const driverTooOld = (version: string, floor: string): boolean =>
  /^\d+(?:\.\d+)*$/.test(version) && compareDriverVersions(version, floor) < 0;
const isOnnx = (modality: BackendModality): boolean => modality === 'tts' || modality === 'embeddings';
export function backendChoicesFor(modality: BackendModality, facts: BackendFacts): BackendChoice[] {
  if (isOnnx(modality)) {
    const values: BackendPreference[] =
      // Our engines use Metal on Apple silicon only: an Intel Mac runs them on the processor.
      facts.platform === 'darwin' && facts.arch !== 'arm64'
        ? ['auto', 'cpu']
        : facts.platform === 'darwin'
          ? modality === 'embeddings'
            ? ['auto', 'webgpu', 'cpu']
            : ['auto', 'metal', 'webgpu', 'cpu']
          : facts.platform === 'win32'
            ? [
                'auto',
                'cuda',
                ...(modality === 'embeddings' && facts.onnxQnn ? ['hexagon' as const] : []),
                'directml',
                'webgpu',
                'cpu'
              ]
            : ['auto', 'cuda', 'webgpu', 'cpu'];
    const built = (value: BackendPreference): boolean => {
      const chip = value === 'metal' ? 'ane' : value;
      return chip === 'auto' || (facts.onnxChips?.includes(chip) ?? true);
    };
    return values.map(value =>
      value === 'cuda'
        ? { value, available: facts.onnxCuda.usable, reason: facts.onnxCuda.reason }
        : value === 'hexagon'
          ? {
              value,
              available: Boolean(facts.onnxQnn?.usable),
              ...(facts.onnxQnn?.usable ? {} : { reason: facts.onnxQnn?.reason ?? { code: 'no-device' } })
            }
          : built(value)
            ? { value, available: true }
            : { value, available: false, reason: { code: 'not-installed' } }
    );
  }
  const engines = facts.engines[modality] ?? [];
  const choices: BackendChoice[] = [{ value: 'auto', available: engines.length > 0 }];
  for (const backend of ['cuda', 'vulkan', 'metal', 'intel-npu'] as const) {
    const candidates = engines.filter(engine => engine.backend === backend);
    const floor = NVIDIA_DRIVER_FLOORS.cuda12[facts.platform as 'win32' | 'linux'];
    const oldDriver = backend === 'cuda' && facts.nvidiaDriver && floor && driverTooOld(facts.nvidiaDriver, floor);
    const needsPack = backend === 'cuda' && facts.nvidiaDriver && facts.pack.offered && !facts.pack.installed;
    if (!candidates.length && !oldDriver && !needsPack) {
      continue;
    }
    let reason: BackendReason | undefined;
    if (oldDriver) {
      reason = { code: 'driver-too-old', have: facts.nvidiaDriver!, need: floor };
    } else if (facts.demoted[modality]?.includes(backend)) {
      reason = { code: 'failed-this-session' };
    } else if (candidates.length) {
      if (!candidates.some(engine => engine.usable)) {
        reason = candidates[0].reason ?? { code: 'no-device' };
      }
    } else if (needsPack) {
      reason = { code: 'needs-pack' };
    } else {
      continue;
    }
    choices.push({ value: backend, available: !reason, ...(reason ? { reason } : {}) });
  }
  choices.push({ value: 'cpu', available: engines.length > 0 });
  return choices;
}
export function backendLadder(
  modality: BackendModality,
  preference: BackendPreference,
  facts: BackendFacts
): BackendStep[] {
  // One router (OGAI-E): the ladder is a planRoute plan over what this machine offers (engine/ladder.ts).
  const usable =
    preference !== 'auto' &&
    backendChoicesFor(modality, facts).some(choice => choice.value === preference && choice.available);
  return routeBackendLadder(modality, preference, facts, usable);
}
export function backendReasonText(reason: BackendReason): string {
  switch (reason.code) {
    case 'needs-pack':
      return 'Needs the NVIDIA speed-up download';
    case 'driver-too-old':
      return `Needs ${reason.driver ?? 'NVIDIA'} driver ${reason.need} or newer (you have ${reason.have})`;
    case 'no-device':
      return 'No usable GPU found';
    case 'not-installed':
      return 'Not installed';
    case 'failed-this-session':
      return 'Stopped responding this session';
    case 'not-verified':
      return 'Not yet tested on this computer';
    case 'probe-failed':
      return 'The GPU build did not start';
  }
}
export function normalizeBackendPreference(_modality: BackendModality, value: unknown): BackendPreference {
  return ['auto', 'cuda', 'vulkan', 'metal', 'intel-npu', 'hexagon', 'webgpu', 'directml', 'cpu'].includes(
    value as string
  )
    ? (value as BackendPreference)
    : 'auto';
}
