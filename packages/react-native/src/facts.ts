import { ENGINE_RANKING_SEED, phoneEngines, type EngineDevice, type HostEngines, type PhoneFacts } from '@ogai/router';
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
  /** The devices llama.rn registered at start-up. */
  llamaDevices: LlamaDeviceInfo[];
}

/** The runtimes and types this package runs. The router knows more; these are the ones wired to an engine here. */
const RUNS: Readonly<Record<string, readonly string[]>> = {
  'llama.cpp': ['chat', 'embed', 'rerank']
};

/** Build the router's view of a phone from what it reports. Pure apart from its inputs, so tests run it in Node. */
export function phoneFrom(
  identity: PhoneIdentity,
  llamaDevices: LlamaDeviceInfo[],
  /** Chips the app measured itself, on this phone with this model, and found right. */
  verified: readonly EngineDevice[] = [],
  /** The model to run: some NPUs take only the models that were checked on them. */
  model?: string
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
    vulkan: !!gpuDevice && /^vulkan/i.test(gpuDevice)
  };
  const all = phoneEngines(facts);
  const engines: HostEngines = {
    inventory: all.inventory,
    capabilities: all.capabilities
      .filter(cap => RUNS[cap.runtime])
      .map(cap => ({ ...cap, types: cap.types.filter(t => RUNS[cap.runtime].includes(t)) }))
      .filter(cap => cap.types.length > 0),
    // Say exactly why a chip is off: the router's generic words, replaced by what we measured on this chip.
    unavailable: all.unavailable
      .filter(u => RUNS[u.runtime])
      .map(u => {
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
    ...(gpuDevice ? { gpuDevice } : {}),
    ...(vendor === 'qualcomm' && hexagonArch(identity.socModel) !== undefined
      ? { hexagonArch: hexagonArch(identity.socModel) }
      : {}),
    ...(identity.os === 'ios' && appleChip(identity.machine) ? { appleChip: appleChip(identity.machine) } : {})
  };
}

/** The speed table the router orders steps by. */
export const RANKING = ENGINE_RANKING_SEED;
