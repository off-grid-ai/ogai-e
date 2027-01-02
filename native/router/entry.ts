// The OGAI-E router for native apps. Swift (JavaScriptCore) and Kotlin (QuickJS) load the bundle built from this
// file, so the iPhone and Android SDKs route by the same TypeScript as everything else: one copy of the rules.
// JSON in, JSON out: the host probes the phone and runs the steps; this file decides the order and the ran_on.
import {
  ENGINE_RANKING_SEED,
  engineRanOn,
  missedChip,
  phoneEngines,
  phoneReportedDevice,
  planRoute,
  readChipFamily,
  type EngineDevice,
  type EngineFormat,
  type EngineModelFile,
  type EngineRequest,
  type EngineRuntime,
  type EngineType,
  type HostEngines,
  type PhoneFacts,
  type RejectedCandidate
} from '../../packages/router/src/engine';

export interface NativePlanInput {
  facts: PhoneFacts;
  /** Runtimes this SDK build carries ('llama.cpp'). Anything else the phone could run is listed, not planned. */
  runtimes: EngineRuntime[];
  request: Omit<EngineRequest, 'input'> & { input?: Record<string, unknown> };
  /** The model's files; a single GGUF path when the app only knows that. */
  files?: EngineModelFile[];
  demoted?: { runtime: EngineRuntime; device: EngineDevice }[];
}

function hostFor(input: NativePlanInput): HostEngines {
  const engines = phoneEngines(input.facts);
  const carried = new Set(input.runtimes);
  return { ...engines, capabilities: engines.capabilities.filter(c => carried.has(c.runtime)) };
}

function filesFor(input: NativePlanInput): EngineModelFile[] {
  return input.files?.length ? input.files : [{ format: 'gguf' as EngineFormat, bytes: 0 }];
}

/** Ordered steps for one request on this phone, with everything left out and why. */
export function plan(json: string): string {
  const input = JSON.parse(json) as NativePlanInput;
  const engines = hostFor(input);
  const asked = { ...input.request, input: input.request.input ?? {} } as EngineRequest;
  const { request, family } = readChipFamily(asked, engines);
  const type = request.type as EngineType;
  const result = planRoute(request, {
    model: { id: request.model, types: [type], files: filesFor(input) },
    capabilities: engines.capabilities,
    inventory: engines.inventory,
    ranking: ENGINE_RANKING_SEED,
    demoted: input.demoted
  });
  const unavailable: RejectedCandidate[] = engines.unavailable
    .filter(u => u.types.includes(type))
    .map(u => ({
      runtime: u.runtime,
      device: u.device,
      code: 'device-unusable',
      detail: 'detail' in u.reason && u.reason.detail ? u.reason.detail : u.reason.code
    }));
  return JSON.stringify({
    steps: result.steps,
    rejected: [...result.rejected, ...unavailable],
    allowFallbacks: result.allowFallbacks,
    deviceClass: engines.inventory.deviceClass,
    ...(family ? { family } : {})
  });
}

export interface NativeRanOnInput {
  facts: PhoneFacts;
  runtimes: EngineRuntime[];
  type: EngineType;
  /** The step the router put first. */
  planned: { runtime: EngineRuntime; device: EngineDevice };
  /** The step that answered, and the engine's own words for where it ran ('MTL0', 'HTP0', 'GPUOpenCL', 'CPU'). */
  ran: { runtime: EngineRuntime; device: EngineDevice; backend?: string };
  /** Steps that failed before any output, in order. */
  tried: { runtime: EngineRuntime; device: EngineDevice; reason: string }[];
  family?: { word: 'npu' | 'gpu'; device?: EngineDevice };
}

/** The ran_on record for a reply: where it really ran, and every move on the way, never silent. */
export function ranOn(json: string): string {
  const input = JSON.parse(json) as NativeRanOnInput;
  const device = phoneReportedDevice(input.facts, input.ran.backend) ?? input.ran.device;
  const record = engineRanOn(input.ran, input.ran.backend, device);
  const fallback_from = [...input.tried, ...record.fallback_from];
  if (input.family) {
    const miss = missedChip(
      input.family,
      input.type,
      { runtime: record.runtime, device: record.device === 'unknown' ? input.ran.device : record.device },
      hostFor(input as unknown as NativePlanInput)
    );
    if (miss) fallback_from.push(miss);
  }
  return JSON.stringify({ ...record, planned: input.planned, fallback_from });
}

/** The phone as the router sees it: device class, usable chips, and the runtimes it would pick from. */
export function engines(json: string): string {
  return JSON.stringify(hostFor(JSON.parse(json) as NativePlanInput));
}

export const version = '0.6.1';
