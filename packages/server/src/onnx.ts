// Which chip a small ONNX model runs on: search, re-ranking, page reading and the like. One ort-server program serves
// every chip; chips.json beside it names the ones its ONNX Runtime was built with.
import fs from 'node:fs';
import path from 'node:path';
import type { EngineDevice, EngineRequest, EngineType, LemonadeSystemInfo } from '@ogai/router';
import { ask, type LemonadeHost } from './lemonade-run.js';

export const ONNX_RECIPE = 'onnxruntime';

/** ort-server's name for a chip, where the engine service has another. */
const SERVICE_NAMES: Record<string, string> = { dml: 'directml', coreml: 'ane', qnn: 'hexagon' };

/** The chips this ort-server can be started on, as the engine service names them. The processor when it doesn't say. */
export function onnxBackends(program: string, absent: readonly string[] = []): string[] {
  let named: unknown;
  try {
    named = JSON.parse(fs.readFileSync(path.join(path.dirname(program), 'chips.json'), 'utf8'));
  } catch {
    named = undefined;
  }
  const chips = Array.isArray(named) ? named.filter(chip => typeof chip === 'string') : [];
  const here = chips.map(chip => SERVICE_NAMES[chip] ?? chip).filter(chip => !absent.includes(chip));
  return [...new Set([...here, 'cpu'])];
}

/**
 * Whether a folder has what ort-server needs for an NVIDIA card. On Windows that is ONNX Runtime's own CUDA build, the
 * rule ort-server follows: NVIDIA's libraries alone may be there for chat only. Elsewhere it is NVIDIA's largest maths
 * library, which the CUDA build can not start without.
 */
function hasCuda(folder: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32')
    return ['onnxruntime.dll', 'onnxruntime_providers_cuda.dll'].every(name => fs.existsSync(path.join(folder, name)));
  return fs.existsSync(folder) && fs.readdirSync(folder).some(name => /^(lib)?cublasLt/i.test(name));
}

/**
 * The chips search, voices and the other small ONNX models can be given with an engine folder. NVIDIA's libraries may
 * also be kept outside it, beside the engines an app names in `programs`: that folder is `nvidia`.
 */
export function onnxChipsHere(
  engineDir: string,
  nvidia?: string,
  platform: NodeJS.Platform = process.platform
): EngineDevice[] {
  const bin = path.join(engineDir, 'bin');
  const program = path.join(bin, 'ort-server', process.platform === 'win32' ? 'ort-server.exe' : 'ort-server');
  const folders = ['ort-server', 'onnx-cuda', 'cuda-runtime'].map(name => path.join(bin, name));
  const cuda = [...folders, ...(nvidia ? [nvidia] : [])].some(folder => hasCuda(folder, platform));
  return onnxBackends(program, cuda ? [] : ['cuda']) as EngineDevice[];
}

/** The engine service's settings for ort-server. `searched` are the folders it looks in for libraries. */
export function onnxConfig(
  program: string,
  absent: readonly string[] = [],
  searched: readonly string[] = [],
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const own = path.dirname(program);
  // Linux may have NVIDIA's libraries installed for every program, where no folder of ours shows them.
  const cuda =
    platform !== 'win32' ||
    [own, path.join(own, '..', 'onnx-cuda'), ...searched].some(folder => hasCuda(folder, platform));
  const backends = onnxBackends(program, cuda ? absent : [...absent, 'cuda']);
  return {
    // A service that can't choose a chip knows no "backend" here, and refuses settings it doesn't know.
    ...(backends.length > 1 ? { backend: automaticOnnx(backends)[0] ?? 'cpu' } : {}),
    ...Object.fromEntries(backends.map(backend => [`${backend}_bin`, program]))
  };
}

/**
 * The chips to try when nobody names one, best first. The others run only when asked for:
 * - WebGPU off Windows: a search on it beside a chat broke the chat and froze a whole Mac.
 * - Core ML: a search model took about 450 ms a passage there against 50 ms on the processor.
 * - The Snapdragon NPU: it needs a copy of the model compiled for it.
 * Re-ranking skips WebGPU: its model is a quantized one, which took
 * 1,080 ms for 24 passages there against 220 ms on the processor. Search models are three times faster on WebGPU.
 */
export const automaticOnnx = (
  backends: readonly string[],
  type?: EngineType,
  platform: NodeJS.Platform = process.platform
): string[] =>
  (platform === 'win32' ? ['cuda', 'directml', 'webgpu', 'cpu'] : ['cuda', 'cpu'])
    .filter(chip => type !== 'rerank' || chip !== 'webgpu')
    .filter(chip => backends.includes(chip));

/** The chips a request asks for by name, whether it insists or only prefers. */
const askedFor = ({ device, provider }: EngineRequest): string[] => [
  ...(device ? [device] : []),
  ...(provider?.prefer_devices ?? [])
];

/** Where these models may run, request by request. */
export class OnnxChips {
  /** Chips a model would not load on, tried last from then on so that each request is not slowed by them again. */
  private readonly refused = new Map<string, Set<string>>();

  /** What the engine service reports, with the chips this request may use: the automatic ones and those it asks for. */
  offered(info: LemonadeSystemInfo, request: EngineRequest): LemonadeSystemInfo {
    const reported = info.recipes?.[ONNX_RECIPE]?.backends ?? {};
    const may = new Set([...automaticOnnx(Object.keys(reported), request.type), ...askedFor(request)]);
    const backends = Object.fromEntries(Object.entries(reported).filter(([chip]) => may.has(chip)));
    // Each load names its chip, so the service's own default rules none out.
    return { ...info, config: undefined, recipes: { ...info.recipes, [ONNX_RECIPE]: { backends } } };
  }

  demoted(model: string): { runtime: 'lemonade'; device: EngineDevice }[] {
    return [...(this.refused.get(model) ?? [])].map(device => ({
      runtime: 'lemonade',
      device: device as EngineDevice
    }));
  }

  /** The model in memory on this chip, or on the one it is on already when the request asks for none. */
  async ready(
    host: LemonadeHost,
    model: string,
    device: string,
    request: EngineRequest,
    loadOn: () => Promise<boolean>
  ): Promise<boolean> {
    const on = await loadedOn(host, model);
    if (on && (on === device || !askedFor(request).length)) return true;
    // Only a request that insists on a chip tries one that already refused this model.
    if (!request.device && this.refused.get(model)?.has(device)) return false;
    if (await loadOn()) return true;
    this.refused.set(model, (this.refused.get(model) ?? new Set()).add(device));
    return false;
  }

  /** Try every chip again: for one model that was freed, or for all of them when the engines are new. */
  forget(model?: string): void {
    if (model) this.refused.delete(model);
    else this.refused.clear();
  }
}

/** The chip a model was loaded for, or undefined when it is not in memory. */
async function loadedOn(host: LemonadeHost, model: string): Promise<string | undefined> {
  const reply = await ask(host, '/api/v1/health');
  const { all_models_loaded: loaded = [] } = (await reply.json().catch(() => ({}))) as {
    all_models_loaded?: { model_name: string; recipe_options?: Record<string, unknown> }[];
  };
  const found = loaded.find(({ model_name }) => model_name === model);
  if (!found) return undefined;
  const chip = found.recipe_options?.[`${ONNX_RECIPE}_backend`];
  return typeof chip === 'string' && chip ? chip : 'cpu';
}
