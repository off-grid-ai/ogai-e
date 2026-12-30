// OGAI-E one router: the desktop backend ladder is a plan from planRoute. The host policy below only says which
// devices a modality may use (and why not the rest); planRoute alone decides the order.
import type { BackendFacts, BackendModality, BackendPreference, BackendStep, OnnxDevice } from '../backend-policy';
import type { EngineDevice, EngineType, RuntimeCapability } from './contract';
import { planRoute } from './route';

const ONNX_TO_DEVICE: Record<OnnxDevice, EngineDevice> = {
  cuda: 'cuda',
  dml: 'directml',
  webgpu: 'webgpu',
  coreml: 'ane',
  qnn: 'hexagon',
  cpu: 'cpu'
};
const DEVICE_TO_ONNX = new Map<EngineDevice, OnnxDevice>(
  (Object.entries(ONNX_TO_DEVICE) as [OnnxDevice, EngineDevice][]).map(([onnx, device]) => [device, onnx])
);
const PREFERENCE_TO_ONNX: Record<BackendPreference, OnnxDevice | undefined> = {
  auto: undefined,
  cuda: 'cuda',
  vulkan: undefined,
  metal: 'coreml',
  'intel-npu': undefined,
  hexagon: 'qnn',
  webgpu: 'webgpu',
  directml: 'dml',
  cpu: 'cpu'
};
const MODALITY_TYPE: Record<BackendModality, EngineType> = {
  llm: 'chat',
  image: 'image',
  video: 'video',
  stt: 'stt',
  tts: 'tts',
  grounding: 'chat',
  decision: 'chat',
  embeddings: 'embed'
};

/** The order planRoute gives `devices` (all usable) for one runtime, led by `prefer`. */
function order(
  type: EngineType,
  runtime: string,
  devices: readonly EngineDevice[],
  prefer: readonly EngineDevice[]
): EngineDevice[] {
  const capability: RuntimeCapability = { runtime, types: [type], formats: ['ladder'], devices: [...devices] };
  const plan = planRoute(
    { type, model: '', input: {}, provider: { prefer_devices: [...prefer] } },
    {
      model: { id: '', types: [type], files: [{ format: 'ladder', bytes: 0 }] },
      capabilities: [capability],
      inventory: { deviceClass: 'x86-cpu', devices: devices.map(device => ({ device, usable: true })) },
      // Only the device order: no speed table, or the seed's CPU rows would reorder every ladder.
      ranking: []
    }
  );
  return plan.steps.map(step => step.device);
}

/**
 * ONNX devices a modality may use on this platform.
 * Search embeddings on macOS never use Core ML: it ran MiniLM at about 450 ms a passage against 50 ms on the CPU
 * (measured 2026-10-15), and the multilingual embedder on Core ML ended the app mid-batch. WebGPU only when chosen
 * off Windows: a second process running the embedder on WebGPU caused a GPU page fault that wedged the chat engine
 * ("Compute error") and froze the Mac. On the CPU a query vector costs about 60-90 ms and the GPU stays free for chat.
 */
function onnxOffered(modality: BackendModality, preference: BackendPreference, facts: BackendFacts): OnnxDevice[] {
  const { onnxChips } = facts;
  const usual = onnxUsual(modality, preference, facts);
  return onnxChips ? usual.filter(chip => chip === 'cpu' || onnxChips.includes(ONNX_TO_DEVICE[chip])) : usual;
}

/** The same, for an ONNX engine built for every chip of the platform. */
function onnxUsual(modality: BackendModality, preference: BackendPreference, facts: BackendFacts): OnnxDevice[] {
  if (preference === 'cpu') return ['cpu'];
  // A Windows arm64 Hexagon NPU runs search and re-ranking when asked for (device "npu" or the setting), as the Intel NPU
  // runs chat: the default stays on the GPU. A failed NPU start moves on to DirectML, then the CPU.
  if (preference === 'hexagon' && modality === 'embeddings' && facts.onnxQnn?.usable) return ['qnn', 'dml', 'cpu'];
  if (preference === 'webgpu' && facts.platform !== 'win32') return ['webgpu', 'cpu'];
  const cuda: OnnxDevice[] = facts.onnxCuda.usable ? ['cuda'] : [];
  if (facts.platform === 'darwin')
    return modality === 'embeddings' || facts.arch !== 'arm64' ? ['cpu'] : ['coreml', 'cpu'];
  if (facts.platform === 'win32') return [...cuda, 'dml', 'webgpu', 'cpu'];
  return [...cuda, 'cpu'];
}

/** The ONNX devices a modality may use here by default, as router devices (GET /v1/engines reads the same policy). */
export function onnxEngineDevices(modality: BackendModality, facts: BackendFacts): EngineDevice[] {
  const devices = onnxOffered(modality, 'auto', facts).map(onnx => ONNX_TO_DEVICE[onnx]);
  return modality === 'embeddings' && facts.onnxQnn?.usable ? ['hexagon', ...devices] : devices;
}

/**
 * The desktop ladder for one modality, planned by the shared router. `preferenceUsable` says whether the person's
 * setting names a backend this machine offers (backendChoicesFor); a setting it does not offer leaves the default.
 */
export function routeBackendLadder(
  modality: BackendModality,
  preference: BackendPreference,
  facts: BackendFacts,
  preferenceUsable: boolean
): BackendStep[] {
  const type = MODALITY_TYPE[modality];
  if (modality === 'tts' || modality === 'embeddings') {
    const offered = onnxOffered(modality, preference, facts).map(onnx => ONNX_TO_DEVICE[onnx]);
    const wanted = PREFERENCE_TO_ONNX[preference];
    const prefer = wanted && preferenceUsable ? [ONNX_TO_DEVICE[wanted]] : [];
    return order(type, 'onnxruntime', offered, prefer).map(device => {
      const engine = DEVICE_TO_ONNX.get(device) ?? 'cpu';
      return { engine, backend: engine, cpuOnly: engine === 'cpu' };
    });
  }
  const engines = facts.engines[modality] ?? [];
  // The last resort is always the CPU build (or the only build there is), whatever the plan says.
  const cpu = engines.find(engine => engine.backend === 'cpu') ?? engines[0];
  if (!cpu) return [];
  const cpuStep: BackendStep = { engine: cpu.id, backend: cpu.backend, cpuOnly: true };
  if (preference === 'cpu') return [cpuStep];
  // A backend that failed this session, or cannot run here, is not offered at all.
  const accelerated = engines.filter(
    engine => engine.backend !== 'cpu' && engine.usable && !facts.demoted[modality]?.includes(engine.backend)
  );
  const prefer: EngineDevice[] = preference === 'auto' ? ['cuda'] : [preference as EngineDevice, 'cuda'];
  const devices = [...new Set(accelerated.map(engine => engine.backend as EngineDevice))];
  const planned = order(type, 'native', devices, prefer);
  const steps = planned.flatMap(device =>
    accelerated
      .filter(engine => engine.backend === device)
      .map(engine => ({ engine: engine.id, backend: engine.backend, cpuOnly: false }))
  );
  return [...steps, cpuStep];
}
