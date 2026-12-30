import { initLlama, type ContextParams, type LlamaContext } from '@ogai/llama.rn';
import {
  EngineRouteError,
  EngineStepError,
  loadFailure,
  runRoute,
  type EngineRanOn,
  type RoutePlan
} from '@ogai/router';
import { ENGINE_CPU_REASON_PREFIX, engineFallbackSentence, landedDevice, type LlamaChip } from './chips';
import { OgaiError } from './errors';
import { forgetEngineLog, recentEngineLog, startEngineLog } from './log';
import type { ResolvedModel } from './models';
import type { Phone } from './phone';
import { llamaParams, type LlamaRole, type LoadSettings } from './settings';

/** A model in memory, and how it got there. */
export interface Loaded {
  role: LlamaRole;
  model: ResolvedModel;
  /** The way it was asked for. The same ask again uses it as it is. */
  way: string;
  settings: LoadSettings;
  context: LlamaContext;
  /** The chip it really sits on, which can differ from the one asked for. */
  device: LlamaChip;
  ranOn: EngineRanOn;
  /** Layers it was given to run on that chip. */
  gpuLayers: number;
  /** The engine refused the chip for this model and says why. */
  engineMoved?: string;
  vision: boolean;
  audio: boolean;
  /** It stopped answering (a chip that failed, or an iPhone that took the GPU away in the background). */
  broken: boolean;
  /** Loaded by load(): it stays as it was set up, and a reply that fails is not retried on another chip. */
  kept: boolean;
  /** The chat whose words it holds now. */
  session?: string;
  /** Small jobs beside a reply (counting tokens). It is freed only when they are done. */
  work: Set<Promise<unknown>>;
}

/** Stops the run that has it, whether it already started or not. */
export class Stopper {
  requested = false;
  private act: (() => void) | undefined;
  stop = (): void => {
    this.requested = true;
    this.act?.();
  };
  onStop(act: () => void): void {
    this.act = act;
  }
}

interface Slot {
  held?: Loaded;
  /** Settles when everything asked for so far is done: one thing at a time touches a context. */
  turn: Promise<void>;
  /** Goes up when the model is taken away, so a run still waiting for its turn does not bring it back. */
  taken: number;
  /** Jobs that run or wait for their turn. */
  jobs: number;
  running?: Stopper;
}

/** One model for each role. Phones have little memory, so a new model replaces the old one. */
const slots: Record<LlamaRole, Slot> = {
  chat: { turn: Promise.resolve(), taken: 0, jobs: 0 },
  embed: { turn: Promise.resolve(), taken: 0, jobs: 0 },
  rerank: { turn: Promise.resolve(), taken: 0, jobs: 0 }
};
const ROLES = Object.keys(slots) as LlamaRole[];

async function inTurn<T>(slot: Slot, job: () => Promise<T>): Promise<T> {
  const before = slot.turn;
  slot.jobs += 1;
  let done = (): void => {};
  slot.turn = new Promise(resolve => {
    done = resolve;
  });
  await before;
  try {
    return await job();
  } finally {
    slot.jobs -= 1;
    done();
  }
}

/** How long a chip gets to load. A driver that hangs then gives way to the next chip. The first GPU load on a phone
 *  compiles the engine's kernels: 49 s on an Adreno 735, then 3 to 7 s. */
const LOAD_LIMIT_MS: Partial<Record<LlamaChip, number>> = {
  hexagon: 30_000,
  opencl: 90_000,
  vulkan: 90_000,
  metal: 45_000
};

/** The CPU is the last chip and has no driver to hang on: a big model on slow storage gets all the time it needs. A
 *  search model is small, so one that takes this long is stuck. */
const CPU_LOAD_LIMIT_MS: Partial<Record<LlamaRole, number>> = { embed: 30_000 };
const TIMED_OUT = 'It did not load in';

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function initInTime(params: Record<string, unknown>, role: LlamaRole, chip: LlamaChip): Promise<LlamaContext> {
  const loading = initLlama(params as unknown as ContextParams);
  const limit = (Number(params.n_gpu_layers) > 0 ? LOAD_LIMIT_MS[chip] : undefined) ?? CPU_LOAD_LIMIT_MS[role];
  if (limit === undefined) return loading;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  loading.then(context => (late ? context.release() : undefined)).catch(() => {});
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      late = true;
      reject(new Error(`${TIMED_OUT} ${limit / 1000} seconds.`));
    }, limit);
  });
  return Promise.race([loading, timeout]).finally(() => clearTimeout(timer));
}

/** What the loaded model takes besides text. */
async function senses(
  context: LlamaContext,
  model: ResolvedModel,
  onGpu: boolean
): Promise<{ vision: boolean; audio: boolean }> {
  const none = { vision: false, audio: false };
  if (model.mmprojPath) {
    const ready = await context.initMultimodal({ path: model.mmprojPath, use_gpu: onGpu }).catch(() => false);
    if (!ready) return none;
  }
  if (typeof context.getMultimodalSupport !== 'function') return { ...none, vision: !!model.mmprojPath };
  return context
    .getMultimodalSupport()
    .then(has => ({ vision: !!has?.vision, audio: !!has?.audio }))
    .catch(() => ({ ...none, vision: !!model.mmprojPath }));
}

export interface Ask {
  here: Phone;
  role: LlamaRole;
  model: ResolvedModel;
  settings: LoadSettings;
  plan: RoutePlan;
  way: string;
  /** Chips asked for that this phone can't use, and why. */
  heldBack: EngineRanOn['fallback_from'];
}

/** What the engine is handed to load a model on one chip. */
function paramsFor({ here, role, model, settings }: Omit<Ask, 'way'>, chip: LlamaChip): Record<string, unknown> {
  const at = { os: here.facts.os, ...(here.gpuDevice ? { gpuDevice: here.gpuDevice } : {}) };
  return llamaParams(at, role, model, chip, settings);
}

/**
 * Load the model on the chip the router planned. A load that landed elsewhere (an NPU session that did not open, a
 * GPU the engine refused for this model) fails its step before any output, so the router moves on and writes down
 * why. When the CPU is next and it already sits there, it stays: loading gigabytes again would change nothing.
 */
async function loadOn(ask: Ask, index: number): Promise<Omit<Loaded, 'ranOn' | 'kept' | 'way'> & { missed?: string }> {
  const { here, role, model, settings, plan } = ask;
  const chip = plan.steps[index].device as LlamaChip;
  const os = here.facts.os;
  startEngineLog();
  let context: LlamaContext;
  const params = paramsFor(ask, chip);
  try {
    context = await initInTime(params, role, chip);
  } catch (error) {
    throw new EngineStepError(`llama.cpp did not load on ${chip}: ${say(error)}`);
  }
  const device = landedDevice(os, context);
  const refused = !!context.gpuFallbackFrom || ENGINE_CPU_REASON_PREFIX.test(context.reasonNoGPU ?? '');
  const why =
    device === chip ? undefined : engineFallbackSentence(context.reasonNoGPU) || `The model did not load on ${chip}.`;
  if (why && !(device === 'cpu' && plan.allowFallbacks && plan.steps[index + 1]?.device === 'cpu')) {
    await context.release().catch(() => {});
    throw new EngineStepError(why);
  }
  const onGpu = settings.projector_on_gpu ?? (device !== 'cpu' && device !== 'hexagon');
  const has = role === 'chat' ? await senses(context, model, onGpu) : { vision: false, audio: false };
  return {
    role,
    model,
    settings,
    context,
    device,
    gpuLayers: device === 'cpu' ? 0 : Number(params.n_gpu_layers),
    ...(refused && why ? { engineMoved: why } : {}),
    ...has,
    ...(why ? { missed: why } : {}),
    broken: false,
    work: new Set()
  };
}

async function free(slot: Slot): Promise<void> {
  const held = slot.held;
  if (!held) return;
  while (held.work.size > 0) await Promise.all(held.work);
  delete slot.held;
  await held.context.release().catch(() => {});
}

/**
 * Try a model on the plan's first chip, loaded exactly as a chat would load it, with no other chat model in memory.
 * Nothing stays loaded. `elsewhere` gets the load parameters and runs the try outside this process.
 */
export async function trial<T>(
  prepare: Prepare,
  on: { here: (context: LlamaContext) => Promise<T> } | { elsewhere: (params: Record<string, unknown>) => Promise<T> }
): Promise<{ value: T; device: LlamaChip }> {
  const slot = slots.chat;
  slot.running?.stop();
  return inTurn(slot, async () => {
    const ask = { ...(await prepare()), role: 'chat' as const };
    const device = ask.plan.steps[0].device as LlamaChip;
    const params = paramsFor(ask, device);
    await free(slot);
    if ('elsewhere' in on) return { value: await on.elsewhere(params), device };
    const context = await initInTime(params, 'chat', device);
    try {
      if (landedDevice(ask.here.facts.os, context) !== device)
        throw new OgaiError(engineFallbackSentence(context.reasonNoGPU) || `The model did not load on ${device}.`, 503);
      return { value: await on.here(context), device };
    } finally {
      await context.release().catch(() => {});
    }
  });
}

/** Every chip refused: say why in words, with the engine's own lines beside it. */
function refusal(type: string, error: EngineRouteError): OgaiError {
  const tried = error.tried.map(t => ({ runtime: t.engine, device: t.device, reason: t.reason }));
  const reasons = tried.map(t => `${t.device}: ${t.reason}`).join('; ');
  const log = recentEngineLog();
  const cause = loadFailure(`${reasons}\n${log}`);
  return new OgaiError(
    [cause?.reason, `Every chip refused this ${type}: ${reasons}`].filter(Boolean).join(' '),
    503,
    tried,
    cause?.code ?? (tried[tried.length - 1]?.reason.includes(TIMED_OUT) ? 'load_timed_out' : undefined),
    log || undefined
  );
}

/** Load, then do `job` on the model, moving down the plan until one chip does both. */
async function climb<T>(
  slot: Slot,
  ask: Ask,
  kept: boolean,
  job: (loaded: Loaded) => Promise<T>,
  /** The chip that just refused this request, when the model already sat on one. */
  before?: { ranOn: EngineRanOn; reason: string }
): Promise<T> {
  forgetEngineLog();
  const tried: EngineRanOn['fallback_from'] = before ? [] : [...ask.heldBack];
  if (before) {
    const { runtime, device, fallback_from } = before.ranOn;
    tried.push(...fallback_from, { runtime, device: device as LlamaChip, reason: before.reason });
  }
  const planned = before?.ranOn.planned ?? {
    runtime: ask.plan.steps[0].runtime,
    device: ask.plan.steps[0].device
  };
  let index = -1;
  try {
    const { value } = await runRoute(ask.plan, async step => {
      index = ask.plan.steps.indexOf(step);
      try {
        await free(slot);
        const { missed, ...loaded } = await loadOn(ask, index);
        if (missed) tried.push({ runtime: step.runtime, device: step.device, reason: missed });
        const ranOn: EngineRanOn = {
          runtime: step.runtime,
          device: loaded.device,
          planned,
          fallback_from: [...tried]
        };
        slot.held = { ...loaded, way: ask.way, kept, ranOn };
        return await job(slot.held);
      } catch (error) {
        tried.push({ runtime: step.runtime, device: step.device, reason: say(error) });
        throw error;
      }
    });
    return value;
  } catch (error) {
    if (error instanceof EngineRouteError) throw refusal(ask.role, error);
    throw error;
  }
}

/** The way to a model that is not in memory yet. Only worked out when it is needed. */
export type Prepare = () => Promise<Omit<Ask, 'role' | 'way'>>;

export interface Wanted {
  /** A catalog name, a URL or a path, as it was asked for. */
  model: string;
  mmproj?: string;
  /** The settings and chip asked for, or undefined to take the model as it is loaded. */
  way?: string;
}

function fits(held: Loaded | undefined, wanted: Wanted): held is Loaded {
  return (
    !!held &&
    (held.model.id === wanted.model || held.model.path === wanted.model) &&
    (wanted.mmproj === undefined || held.model.mmproj === wanted.mmproj) &&
    (wanted.way === undefined || held.way === wanted.way)
  );
}

/** Load a model and keep it. The one in memory stays when it already is what was asked for. */
export async function keep(role: LlamaRole, wanted: Wanted, prepare: Prepare): Promise<Loaded> {
  const slot = slots[role];
  const way = wanted.way ?? '';
  const ready = (): Loaded | undefined =>
    fits(slot.held, { ...wanted, way }) && !slot.held.broken ? slot.held : undefined;
  const now = ready();
  if (now) {
    now.kept = true;
    return now;
  }
  const work = inTurn(slot, async () => {
    const landed = ready();
    if (landed) {
      landed.kept = true;
      return landed;
    }
    return climb(slot, { ...(await prepare()), role, way }, true, loaded => Promise.resolve(loaded));
  });
  // A reply still being written on the old model gives way to the new one.
  slot.running?.stop();
  return work;
}

/** Run a job on a model, loading it first when it is not in memory. Jobs on one model take turns. */
export async function use<T>(
  role: LlamaRole,
  wanted: Wanted,
  prepare: Prepare,
  stopper: Stopper,
  job: (loaded: Loaded) => Promise<T>
): Promise<T> {
  const slot = slots[role];
  const taken = slot.taken;
  return inTurn(slot, async () => {
    if (slot.taken !== taken) throw new OgaiError('The model was unloaded before this could run.', 409);
    slot.running = stopper;
    try {
      const held = slot.held;
      if (fits(held, wanted)) {
        if (held.broken) return await again(slot, held, prepare, job);
        try {
          return await job(held);
        } catch (error) {
          const retry = !held.kept && error instanceof EngineStepError && !error.outputStarted;
          if (!retry) throw error;
          const ask = await prepare();
          const steps = ask.plan.steps.filter(step => step.device !== held.device);
          if (!steps.length || !ask.plan.allowFallbacks) throw error;
          return await climb(slot, { ...ask, plan: { ...ask.plan, steps }, role, way: held.way }, false, job, {
            ranOn: held.ranOn,
            reason: error.message
          });
        }
      }
      if (stopper.requested) throw new OgaiError('Stopped before the model was loaded.', 499);
      return await climb(slot, { ...(await prepare()), role, way: wanted.way ?? '' }, false, job);
    } finally {
      delete slot.running;
    }
  });
}

/** A model that stopped answering is loaded again the way it was, and the job runs on the fresh one. */
async function again<T>(slot: Slot, held: Loaded, prepare: Prepare, job: (loaded: Loaded) => Promise<T>): Promise<T> {
  const ask = await prepare();
  // On the chip it sat on first; the rest of the plan stays behind it.
  const steps = [...ask.plan.steps].sort((a, b) => Number(b.device === held.device) - Number(a.device === held.device));
  const plan = { ...ask.plan, steps };
  return climb(
    slot,
    { ...ask, plan, settings: held.settings, model: held.model, role: held.role, way: held.way },
    held.kept,
    job
  );
}

/** A small job on the model in memory (counting tokens), which may run beside a reply. */
export async function beside<T>(role: LlamaRole, job: (context: LlamaContext) => Promise<T>): Promise<T | undefined> {
  const held = slots[role].held;
  if (!held) return undefined;
  const work = job(held.context);
  const settled = work.then(
    () => {},
    () => {}
  );
  held.work.add(settled);
  void settled.then(() => held.work.delete(settled));
  return work;
}

/** Do `job` on the model in memory when nothing runs on it or waits for it; otherwise skip it. */
export async function whenIdle(role: LlamaRole, job: (loaded: Loaded) => Promise<void>): Promise<void> {
  const slot = slots[role];
  const { held } = slot;
  if (held && !held.broken && slot.jobs === 0) await inTurn(slot, () => job(held));
}

export const heldModel = (role: LlamaRole): Loaded | undefined => slots[role].held;

/** Stop what runs on this role's model and give its memory back. */
export async function drop(role: LlamaRole): Promise<void> {
  const slot = slots[role];
  slot.taken += 1;
  slot.running?.stop();
  await inTurn(slot, () => free(slot));
}

/** Release every loaded model, to give the memory back. */
export async function releaseAll(): Promise<void> {
  await Promise.all(ROLES.map(drop));
}
