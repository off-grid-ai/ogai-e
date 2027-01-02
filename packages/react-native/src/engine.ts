import {
  ENGINE_TYPES,
  EngineRouteError,
  EngineStepError,
  loadFailure,
  runRoute,
  type EngineDevice,
  type EngineRanOn,
  type EngineType,
  type LabelItem,
  type RoutePlan
} from '@ogai/router';
import type { ChatAnswer, ChatInput, ChatListeners, ChatParams } from './chat';
import { engineCode, OgaiError } from './errors';
import { measureLoad, measureRelease } from './freeMemory';
import type { Enlarging, Filming } from './media/clips';
import type { Drawing } from './media/pictureEngines';
import { forgetEngineLog, recentEngineLog } from './log';
import type { Timed } from './measure';
import type { ResolvedModel } from './models';
import type { Phone } from './phone';
import type { LoadSettings } from './settings';
import type { Heard, Listening, Speaking } from './speech/types';
import type { Ranked } from './texts';
import { TIMED_OUT } from './time';

/** What an engine says about a model it holds, for LoadedModel. */
export interface About {
  trained_context?: number;
  parameters?: number;
  embedding_size?: number;
  engine_devices: string[];
  tools: boolean;
  chat_template?: string;
}

/**
 * A model inside one engine. Everything outside an engine's own files talks to it through this. Each kind of work is one
 * optional method, and an engine has the ones it can do.
 */
export interface EngineModel {
  /** The chip it really sits on, which can differ from the one asked for. */
  readonly device: EngineDevice;
  /** Tokens it holds. */
  readonly size?: number;
  /** Layers it was given to run on that chip. */
  readonly gpuLayers?: number;
  /** Read from its file as it goes, to save memory. */
  readonly lowMemory?: boolean;
  readonly vision?: boolean;
  readonly audio?: boolean;
  /** The engine refused the chip for this model and says why. */
  readonly moved?: string;
  /** It stopped answering (a chip that failed, or an iPhone that took the GPU away in the background). */
  broken: boolean;
  /** Gone, it holds no memory, whatever the system still counts (freeMemory.ts). */
  readonly keepsFreed?: boolean;
  /** It can go on from the words of a reply that was cut off (`continue`). */
  readonly writesOn?: boolean;
  about(): About;
  /** A reply in the named chat, or beside the chat it holds, which then goes on as if nothing came between. */
  chat?(
    session: string | undefined,
    input: ChatInput,
    params: ChatParams,
    listeners: ChatListeners,
    stopper: Stopper
  ): Promise<Timed<ChatAnswer>>;
  embed?(texts: string[], stopper: Stopper): Promise<Timed<number[][]>>;
  rerank?(query: string, documents: string[]): Promise<Timed<Ranked[]>>;
  /** How likely each of the model's labels is for the picture at this path, the likeliest first. */
  label?(picture: string): Promise<Timed<LabelItem[]>>;
  transcribe?(job: Listening, stopper: Stopper): Promise<Timed<Heard>>;
  speak?(job: Speaking, stopper: Stopper): Promise<Timed<void>>;
  draw?: Drawing;
  film?: Filming;
  /** Make a clip larger. */
  enlarge?: Enlarging;
  /** Left out by an engine that does not show its tokens. */
  tokenize?(text: string): Promise<number[]>;
  /** Drop what it has read. */
  forget?(): Promise<void>;
  /** Keep what it has read of its chat in a file. */
  keepChat?(): Promise<void>;
  release(): Promise<void>;
}

/** Puts a model on the chip of one step of the plan. `missed` says why it sits on the plan's next chip instead. */
export type Loader = (ask: Ask, index: number) => Promise<{ engine: EngineModel; missed?: string }>;

/** Checks that a model fits in memory in place of the one there, and says how to load it. Rejects when it does not. */
export type FitCheck = (ask: Ask, held: Loaded | undefined) => Promise<LoadSettings>;

/** A model in memory, and how it got there. */
export interface Loaded {
  role: EngineType;
  model: ResolvedModel;
  /** The way it was asked for. The same ask again uses it as it is. */
  way: string;
  settings: LoadSettings;
  engine: EngineModel;
  ranOn: EngineRanOn;
  /** Loaded by load(): it stays as it was set up, and a reply that fails is not retried on another chip. */
  kept: boolean;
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

/** One model for each kind. Phones have little memory, so a new model replaces the old one. */
// No prototype, so only the kinds listed here are ever found in it.
const slots: Record<EngineType, Slot> = Object.assign(
  Object.create(null) as Record<EngineType, Slot>,
  Object.fromEntries(
    ENGINE_TYPES.map((type): [EngineType, Slot] => [type, { turn: Promise.resolve(), taken: 0, jobs: 0 }])
  )
);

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

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface Ask {
  here: Phone;
  role: EngineType;
  model: ResolvedModel;
  settings: LoadSettings;
  plan: RoutePlan;
  way: string;
  /** Chips asked for that this phone can't use, and why. */
  heldBack: EngineRanOn['fallback_from'];
  /** This kind's engine for each runtime in the plan. */
  loaders: Readonly<Record<string, Loader>>;
  /** The memory check for each runtime that has one. */
  fits: Readonly<Record<string, FitCheck>>;
  /** Load it even when it does not look like it fits in memory. */
  force?: boolean;
}

/** Rejects when the model did not let go. It is not used again either way. */
async function free(slot: Slot): Promise<void> {
  const held = slot.held;
  if (!held) return;
  while (held.work.size > 0) await Promise.all(held.work);
  delete slot.held;
  await measureRelease(held.role, held.engine.keepsFreed ?? false, () => held.engine.release());
}

/** The same for a load that goes on all the same: what is still there then shows in the memory it finds. */
const makeWay = (slot: Slot): Promise<void> => free(slot).catch(() => {});

/** Do a job with no chat model in memory. What it loads itself, it frees. */
export async function alone<T>(prepare: Prepare, job: (ask: Ask) => Promise<T>): Promise<T> {
  const slot = slots.chat;
  slot.running?.stop();
  return inTurn(slot, async () => {
    const ask: Ask = { ...(await prepare()), role: 'chat', way: '' };
    await makeWay(slot);
    return job(ask);
  });
}

/** Every chip refused: say why in words, with the engine's own lines beside it. */
function refusal(type: string, error: EngineRouteError, said?: string): OgaiError {
  const tried = error.tried.map(t => ({ runtime: t.engine, device: t.device, reason: t.reason }));
  const reasons = tried.map(t => `${t.device}: ${t.reason}`).join('; ');
  const log = recentEngineLog();
  const cause = loadFailure(`${reasons}\n${log}`);
  const known = cause?.code === 'model_load_unexplained' ? undefined : cause?.code;
  return new OgaiError(
    [cause?.reason, `Every chip refused this ${type}: ${reasons}`].filter(Boolean).join(' '),
    503,
    tried,
    known ?? (tried[tried.length - 1]?.reason.includes(TIMED_OUT) ? 'load_timed_out' : (said ?? cause?.code)),
    log || undefined
  );
}

/** The ask with settings that fit in memory in place of what is there. Rejects when it does not fit. */
async function fitted(ask: Ask, held: Loaded | undefined): Promise<Ask> {
  const check = ask.fits[ask.plan.steps[0].runtime];
  return check ? { ...ask, settings: await check(ask, held) } : ask;
}

/** Load, then do `job` on the model, moving down the plan until one chip does both. */
async function climb<T>(
  slot: Slot,
  asked: Ask,
  kept: boolean,
  job: (loaded: Loaded) => Promise<T>,
  /** The chip that just refused this request, when the model already sat on one. */
  before?: { ranOn: EngineRanOn; reason: string }
): Promise<T> {
  forgetEngineLog();
  // Before the model there is let go: one that does not fit leaves things as they were.
  const ask = before ? asked : await fitted(asked, slot.held);
  const tried: EngineRanOn['fallback_from'] = before ? [] : [...ask.heldBack];
  if (before) {
    const { runtime, device, fallback_from } = before.ranOn;
    tried.push(...fallback_from, { runtime, device: device as EngineDevice, reason: before.reason });
  }
  const planned = before?.ranOn.planned ?? {
    runtime: ask.plan.steps[0].runtime,
    device: ask.plan.steps[0].device
  };
  let index = -1;
  let said: string | undefined;
  try {
    const { value } = await runRoute(ask.plan, async step => {
      index = ask.plan.steps.indexOf(step);
      try {
        await makeWay(slot);
        const { engine, missed } = await measureLoad(ask.role, () => ask.loaders[step.runtime](ask, index));
        if (missed) tried.push({ runtime: step.runtime, device: step.device, reason: missed });
        const ranOn: EngineRanOn = {
          runtime: step.runtime,
          device: engine.device,
          planned,
          fallback_from: [...tried]
        };
        const { role, model, settings, way } = ask;
        slot.held = { role, model, settings, way, engine, kept, ranOn, work: new Set() };
        return await job(slot.held);
      } catch (error) {
        tried.push({ runtime: step.runtime, device: step.device, reason: say(error) });
        said = engineCode(error);
        throw error;
      }
    });
    return value;
  } catch (error) {
    if (error instanceof EngineRouteError) throw refusal(ask.role, error, said);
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
export async function keep(role: EngineType, wanted: Wanted, prepare: Prepare): Promise<Loaded> {
  const slot = slots[role];
  const way = wanted.way ?? '';
  const ready = (): Loaded | undefined =>
    fits(slot.held, { ...wanted, way }) && !slot.held.engine.broken ? slot.held : undefined;
  const now = ready();
  if (now) {
    now.kept = true;
    return now;
  }
  // A model that does not fit is refused here, and the reply being written goes on.
  if (slot.running) await fitted({ ...(await prepare()), role, way }, slot.held);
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
  role: EngineType,
  wanted: Wanted,
  prepare: Prepare,
  stopper: Stopper,
  /** `fresh` loads the model again in its place, for a job that outlives a chip's failure. */
  work: (loaded: Loaded, fresh: () => Promise<Loaded>) => Promise<T>
): Promise<T> {
  const slot = slots[role];
  const taken = slot.taken;
  const job = (loaded: Loaded): Promise<T> =>
    work(loaded, () => again(slot, slot.held ?? loaded, prepare, now => Promise.resolve(now)));
  return inTurn(slot, async () => {
    if (slot.taken !== taken) throw new OgaiError('The model was unloaded before this could run.', 409);
    slot.running = stopper;
    try {
      const held = slot.held;
      if (fits(held, wanted)) {
        if (held.engine.broken) return await again(slot, held, prepare, job);
        try {
          return await job(held);
        } catch (error) {
          const retry = !held.kept && error instanceof EngineStepError && !error.outputStarted;
          if (!retry) throw error;
          const ask = await prepare();
          const steps = ask.plan.steps.filter(step => step.device !== held.engine.device);
          if (!steps.length || !ask.plan.allowFallbacks) throw error;
          return await climb(slot, { ...ask, plan: { ...ask.plan, steps }, role, way: held.way }, false, job, {
            ranOn: held.ranOn,
            reason: error.message
          });
        }
      }
      if (stopper.requested) throw new OgaiError('Stopped before the model was loaded.', 499, [], 'stopped');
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
  const steps = [...ask.plan.steps].sort(
    (a, b) => Number(b.device === held.engine.device) - Number(a.device === held.engine.device)
  );
  const plan = { ...ask.plan, steps };
  return climb(
    slot,
    { ...ask, plan, settings: held.settings, model: held.model, role: held.role, way: held.way },
    held.kept,
    job
  );
}

/** A small job on the model in memory (counting tokens), which may run beside a reply. */
export async function beside<T>(
  role: EngineType,
  job: (engine: EngineModel) => Promise<T> | undefined
): Promise<T | undefined> {
  const held = slots[role].held;
  if (!held) return undefined;
  const work = job(held.engine);
  if (!work) return undefined;
  const settled = work.then(
    () => {},
    () => {}
  );
  held.work.add(settled);
  void settled.then(() => held.work.delete(settled));
  return work;
}

/** Do `job` on the model in memory when nothing runs on it or waits for it; otherwise skip it. */
export async function whenIdle(role: EngineType, job: (loaded: Loaded) => Promise<void>): Promise<void> {
  const slot = slots[role];
  const { held } = slot;
  if (held && !held.engine.broken && slot.jobs === 0) await inTurn(slot, () => job(held));
}

export const heldModel = (role: EngineType): Loaded | undefined => slots[role].held;

/** Stop what runs on this role's model and give its memory back. Rejects when the engine could not let it go. */
export async function drop(role: EngineType): Promise<void> {
  const slot = slots[role];
  slot.taken += 1;
  slot.running?.stop();
  await inTurn(slot, () => free(slot));
}

/** Release every loaded model, to give the memory back. */
export async function releaseAll(): Promise<void> {
  await Promise.allSettled(ENGINE_TYPES.map(drop));
}
