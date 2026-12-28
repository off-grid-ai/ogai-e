// OGAI-E router: turns one request into an ordered list of (runtime, device, file) steps, and runs them with
// reported fallbacks. Pure planning (planRoute) is separate from execution (runRoute), so both apps share it and
// each host only supplies the step executor.
import type {
  DeviceInventory,
  EngineDevice,
  EngineFormat,
  EngineModel,
  EngineRequest,
  EngineRunMeta,
  EngineRuntime,
  RuntimeCapability
} from './contract';
import { ENGINE_DEVICES } from './contract';
import { ENGINE_RANKING_SEED, type RankRow } from './ranking';
import { ENGINE_THROUGHPUT_SEED, THROUGHPUT_FROM_CONCURRENCY } from './throughput';
import {
  ENGINE_SPEED_SEED,
  expectedStepMs,
  pickSpeedRow,
  stepShape,
  stepTimeReason,
  type SpeedRow,
  type StepShape
} from './step-time';

/** The engine Lemonade runs for each format only one of its engines reads: Lemonade is the host, not the engine.
 *  Core ML parts in Lemonade are ANEMLL's chat models; Core ML pictures run on our own coreml runtime. */
const LEMONADE_FORMAT_ENGINE: Partial<Record<EngineFormat, EngineRuntime>> = { mlx: 'mlx', mlpackage: 'anemll' };

/** The engine that does a step's work: the step's runtime, or the one engine of the format Lemonade serves. */
export function hostedEngine(step: Pick<RouteStep, 'runtime' | 'format'>): EngineRuntime {
  return (step.runtime === 'lemonade' ? LEMONADE_FORMAT_ENGINE[step.format] : undefined) ?? step.runtime;
}

export interface RouteStep {
  runtime: EngineRuntime;
  device: EngineDevice;
  format: EngineFormat;
  bytes: number;
  /** Speed rank from the table, when there is one for this cell. */
  rank?: number;
  source?: string;
  /** Expected time for this step on this runtime and device, from measured read and write speeds. */
  expected_ms?: number;
  /** Why the step got its place, when step-time routing ranked it. Carried into ran_on. */
  why?: string;
}

export type RouteRejectCode =
  | 'model-type'
  | 'type-unsupported'
  | 'format-unsupported'
  | 'device-absent'
  | 'device-unusable'
  | 'too-big'
  | 'not-pinned'
  | 'not-in-only'
  | 'ignored'
  | 'fallbacks-off';

/** A candidate the plan left out, and why. Shown in the plan so nothing disappears silently. */
export interface RejectedCandidate {
  runtime?: EngineRuntime;
  device?: EngineDevice;
  format?: EngineFormat;
  code: RouteRejectCode;
  detail?: string;
}

export interface RoutePlan {
  steps: RouteStep[];
  rejected: RejectedCandidate[];
  allowFallbacks: boolean;
}

export interface RouteContext {
  model: EngineModel;
  capabilities: readonly RuntimeCapability[];
  inventory: DeviceInventory;
  /** Speed table; the cited seed (ENGINE_RANKING_SEED) when left out, so every app routes by it. */
  ranking?: readonly RankRow[];
  /** Measured read/write speeds; ENGINE_SPEED_SEED when left out. Steps with a row are ranked by expected time. */
  speeds?: readonly SpeedRow[];
  /** This step's prompt and reply length; worked out from the request when left out (stepShape). */
  shape?: StepShape;
  /** Runtime+device pairs that already hold this model: no load time counted for them. */
  loaded?: readonly { runtime: EngineRuntime; device: EngineDevice }[];
  /** Runtime+device pairs that failed this session: tried last. */
  demoted?: readonly { runtime: EngineRuntime; device: EngineDevice }[];
  /** Requests the host is serving right now. From THROUGHPUT_FROM_CONCURRENCY on, a request with no sort of its own
   *  is ranked for throughput, so a busy machine sends work to the engine that batches it. */
  concurrency?: number;
  /** Throughput table; the cited seed (ENGINE_THROUGHPUT_SEED) when left out. */
  throughputRanking?: readonly RankRow[];
}

/** The sort a request gets: its own, else throughput while the host is busy, else speed. */
export function effectiveSort(
  req: Pick<EngineRequest, 'provider'>,
  ctx: Pick<RouteContext, 'concurrency'>
): NonNullable<NonNullable<EngineRequest['provider']>['sort']> {
  return req.provider?.sort ?? ((ctx.concurrency ?? 0) >= THROUGHPUT_FROM_CONCURRENCY ? 'throughput' : 'speed');
}

/** With no ranking for a cell, accelerators first, in this order; the CPU last. */
const DEVICE_ORDER: readonly EngineDevice[] = ENGINE_DEVICES;

/** Expected time and its reason for one runtime+device, when a measured speed row covers the cell. */
function stepTime(
  req: EngineRequest,
  ctx: RouteContext,
  runtime: EngineRuntime,
  engine: EngineRuntime,
  device: EngineDevice
): Pick<RouteStep, 'expected_ms' | 'why'> {
  const speed = pickSpeedRow(
    ctx.speeds ?? ENGINE_SPEED_SEED,
    {
      deviceClass: ctx.inventory.deviceClass,
      chip: ctx.inventory.chip,
      modelId: ctx.model.id,
      type: req.type,
      device
    },
    [runtime, engine]
  );
  if (!speed) return {};
  const shape = ctx.shape ?? stepShape(req);
  const loaded = !!ctx.loaded?.some(l => l.runtime === runtime && l.device === device);
  return { expected_ms: Math.round(expectedStepMs(shape, speed, loaded)), why: stepTimeReason(shape, speed, loaded) };
}

/** Every (runtime, device, file) this machine could run the request on; the rest go to `rejected` with a reason. */
function collectCandidates(req: EngineRequest, ctx: RouteContext, rejected: RejectedCandidate[]): RouteStep[] {
  const devices = new Map(ctx.inventory.devices.map(d => [d.device, d]));
  const candidates: RouteStep[] = [];
  for (const cap of ctx.capabilities) {
    if (!cap.types.includes(req.type)) {
      rejected.push({ runtime: cap.runtime, code: 'type-unsupported' });
      continue;
    }
    const files = ctx.model.files.filter(f => cap.formats.includes(f.format));
    if (!files.length) {
      rejected.push({ runtime: cap.runtime, code: 'format-unsupported', detail: `reads ${cap.formats.join(', ')}` });
      continue;
    }
    for (const device of cap.devices) {
      const found = devices.get(device);
      if (!found) {
        rejected.push({ runtime: cap.runtime, device, code: 'device-absent' });
        continue;
      }
      if (!found.usable) {
        rejected.push({ runtime: cap.runtime, device, code: 'device-unusable', detail: found.reason });
        continue;
      }
      for (const file of files) {
        if (found.memoryBytes !== undefined && file.bytes > found.memoryBytes) {
          rejected.push({
            runtime: cap.runtime,
            device,
            format: file.format,
            code: 'too-big',
            detail: `${file.bytes} > ${found.memoryBytes} bytes`
          });
          continue;
        }
        const engine = hostedEngine({ runtime: cap.runtime, format: file.format });
        const row = (ctx.ranking ?? ENGINE_RANKING_SEED).find(
          r =>
            r.deviceClass === ctx.inventory.deviceClass &&
            r.type === req.type &&
            (r.runtime === cap.runtime || r.runtime === engine) &&
            r.device === device
        );
        const timed = stepTime(req, ctx, cap.runtime, engine, device);
        candidates.push({
          runtime: cap.runtime,
          device,
          format: file.format,
          bytes: file.bytes,
          ...(row ? { rank: row.rank, source: row.source } : {}),
          ...timed
        });
      }
    }
  }
  return candidates;
}

/** Drop what the caller pinned away, limited to `only`, or ignored. */
function applyFilters(req: EngineRequest, candidates: RouteStep[], rejected: RejectedCandidate[]): RouteStep[] {
  const prefs = req.provider ?? {};
  return candidates.filter(step => {
    const why: RouteRejectCode | null =
      (req.engine && step.runtime !== req.engine && hostedEngine(step) !== req.engine) ||
      (req.device && step.device !== req.device)
        ? 'not-pinned'
        : prefs.only?.length && !prefs.only.includes(step.runtime)
          ? 'not-in-only'
          : prefs.ignore?.includes(step.runtime)
            ? 'ignored'
            : null;
    if (why) {
      rejected.push({ runtime: step.runtime, device: step.device, format: step.format, code: why });
    }
    return !why;
  });
}

export function planRoute(req: EngineRequest, ctx: RouteContext): RoutePlan {
  const rejected: RejectedCandidate[] = [];
  if (!ctx.model.types.includes(req.type)) {
    return {
      steps: [],
      rejected: [{ code: 'model-type', detail: `${ctx.model.id} does not do ${req.type}` }],
      allowFallbacks: false
    };
  }
  const prefs = req.provider ?? {};
  const allowFallbacks = prefs.allow_fallbacks ?? !(req.engine || req.device);
  const kept = applyFilters(req, collectCandidates(req, ctx, rejected), rejected);

  const order = prefs.order ?? [];
  const bits = (step: RouteStep) => ctx.model.files.find(f => f.format === step.format)?.bits ?? step.bytes;
  const throughput = ctx.throughputRanking ?? ENGINE_THROUGHPUT_SEED;
  // A cell with no throughput row keeps its speed order, after every ranked one.
  const throughputRank = (step: RouteStep): number => {
    const row = throughput.find(
      r =>
        r.deviceClass === ctx.inventory.deviceClass &&
        r.type === req.type &&
        (r.runtime === step.runtime || r.runtime === hostedEngine(step)) &&
        r.device === step.device
    );
    return row ? row.rank : 1000 + (step.rank ?? 1000);
  };
  const sortKey = (step: RouteStep): number => {
    switch (effectiveSort(req, ctx)) {
      case 'memory':
        return step.bytes;
      case 'quality':
        return -bits(step);
      case 'throughput':
        return throughputRank(step);
      default:
        return step.rank ?? Number.POSITIVE_INFINITY;
    }
  };
  const demoted = (step: RouteStep) =>
    ctx.demoted?.some(d => d.runtime === step.runtime && d.device === step.device) ? 1 : 0;
  const indexIn = <T>(list: readonly T[], value: T) => {
    const i = list.indexOf(value);
    return i < 0 ? Number.POSITIVE_INFINITY : i;
  };
  const preferDevices = prefs.prefer_devices ?? [];
  // Speed sort: a measured expected time for this step beats the fixed rank; unmeasured cells keep the rank order.
  const timeKey = (step: RouteStep) =>
    effectiveSort(req, ctx) === 'speed' ? (step.expected_ms ?? Number.POSITIVE_INFINITY) : 0;
  const keys = (step: RouteStep) => [
    indexIn(order, step.runtime),
    indexIn(preferDevices, step.device),
    demoted(step),
    timeKey(step),
    sortKey(step),
    DEVICE_ORDER.indexOf(step.device)
  ];
  kept.sort((a, b) => {
    const ka = keys(a);
    const kb = keys(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) {
        return ka[i] < kb[i] ? -1 : 1;
      }
    }
    return 0;
  });

  if (!allowFallbacks && kept.length > 1) {
    for (const step of kept.slice(1)) {
      rejected.push({ runtime: step.runtime, device: step.device, format: step.format, code: 'fallbacks-off' });
    }
    return { steps: kept.slice(0, 1), rejected, allowFallbacks };
  }
  return { steps: kept, rejected, allowFallbacks };
}

/** Thrown by a step executor. outputStarted: bytes already reached the caller, so no fallback is possible. */
export class EngineStepError extends Error {
  constructor(
    message: string,
    readonly outputStarted = false
  ) {
    super(message);
    this.name = 'EngineStepError';
  }
}

/** Every candidate failed (or none existed). Carries what was tried and what the plan left out. */
export class EngineRouteError extends Error {
  constructor(
    message: string,
    readonly tried: EngineRunMeta['fallback_from'],
    readonly rejected: RejectedCandidate[]
  ) {
    super(message);
    this.name = 'EngineRouteError';
  }
}

export async function runRoute<T>(
  plan: RoutePlan,
  exec: (step: RouteStep) => Promise<T>
): Promise<{ value: T; meta: EngineRunMeta }> {
  const tried: EngineRunMeta['fallback_from'] = [];
  for (const step of plan.steps) {
    try {
      const value = await exec(step);
      const meta: EngineRunMeta = {
        engine: step.runtime,
        device: step.device,
        format: step.format,
        fallback_from: tried
      };
      if (step.why) meta.why = step.why;
      return { value, meta };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // Fall back only when the host says nothing reached the caller. An unknown error may come mid-stream, and a
      // second engine answering after part of the first one's reply would be a silent mix-up.
      if (!(error instanceof EngineStepError) || error.outputStarted) {
        throw error;
      }
      tried.push({ engine: step.runtime, device: step.device, reason });
      if (!plan.allowFallbacks) {
        break;
      }
    }
  }
  throw new EngineRouteError(
    plan.steps.length ? `every candidate failed (${tried.length} tried)` : 'no runtime can run this request here',
    tried,
    plan.rejected
  );
}
