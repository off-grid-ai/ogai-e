import { Platform } from 'react-native';
import {
  admissionBudgetMB,
  dirtyHeadroomMB,
  exceedsDirtyCeiling,
  hasDirtyPressure,
  phoneLoaderShare,
  planEviction,
  RUNS_ALONE_MARGIN_MB,
  runsAloneFits,
  type EvictionPlan,
  type IncomingModel,
  type EngineType,
  type Resident,
  type ResidentType
} from '@ogai/router';
import { memoryNow, tookOf } from './freeMemory';

/**
 * Room for a model beside the others a phone holds: whether it fits, what goes first, and the wait for memory the
 * system has not handed back yet. The app says what is loaded, lets a model go when told to, and keeps what the person
 * chose. A llama.cpp chat model has the last word at its load (memory.ts), where its chip and its file are known.
 */

/**
 * How much of the phone models may take, as the person chose it. 'conservative': one model at a time. 'balanced':
 * models stay together while they fit. 'aggressive': as balanced, with a larger share and a smaller reserve.
 */
export type LoadingMode = 'conservative' | 'balanced' | 'aggressive';

/** Never given to models: the system and the app itself live in it. */
const RESERVE_MB: Readonly<Record<LoadingMode, number>> = { conservative: 1500, balanced: 1500, aggressive: 800 };
export const memoryReserveMB = (mode: LoadingMode = 'balanced'): number => RESERVE_MB[mode];

const MB = 1024 ** 2;

type Os = 'ios' | 'android';
const osHere = (): Os => (Platform.OS === 'ios' ? 'ios' : 'android');

/** The share of a phone's memory its models may take. */
export function modelShare(totalGB: number, mode: LoadingMode = 'balanced', os: Os = osHere()): number {
  if (mode !== 'aggressive') return phoneLoaderShare(totalGB, os);
  if (totalGB <= 4) return 0.6;
  if (totalGB <= 8) return 0.75;
  return os === 'ios' ? 0.92 : 0.88;
}

/** The most a phone with this much memory gives its models. */
export function modelLimitMB(totalMB: number, mode: LoadingMode = 'balanced', os: Os = osHere()): number {
  return Math.max(0, Math.min(totalMB * modelShare(totalMB / 1024, mode, os), totalMB - memoryReserveMB(mode)));
}

/** A small model always loads, unless memory the system can't page out is involved. */
const FLOOR_MB = 1024;

/** A model about to load. */
export interface ModelNeed extends IncomingModel {
  /** Judged on the kernel's own free memory. The system's figure refused Gemma 4 E4B on a OnePlus Nord 5 with 6.5 GB
   *  available, and it then ran in 5.1. Pictures always are. */
  readsKernelMemory?: boolean;
  /** Free memory to leave on top of `sizeMB`, for a model measured to need less than the usual headroom. */
  reserveMB?: number;
  /**
   * Its own load says whether it fits (a llama.cpp chat model: chatRefusal). Here the others only make way for it. Asked
   * before any of them goes, with what those that go would give back: the words of the refusal, or undefined when it loads.
   */
  refusedAtLoad?: (backMB: number) => Promise<string | undefined>;
  /** Runs fastest copied into memory, and is read from its file when a copy does not fit: the others make way for the
   *  copy when that is enough. */
  prefersCopy?: boolean;
  /** Read from its file from the start: no room is made for a copy. */
  startsMapped?: boolean;
  /** Needs the app to itself: the others go first, then it is judged on the memory that is really free. A video clip
   *  on an iPhone peaks at about 5 GB of a 6 GB limit. */
  runsAlone?: boolean;
  /** Every other model goes, even when there is room. An Android clip runs for 6 to 35 minutes, and a chat model kept
   *  beside it on a 12 GB OnePlus Nord 5 left 0.8 GB free and 5.8 GB in swap. */
  unloadsOthers?: boolean;
}

/** What the app holds and reads, asked for again each time: both change while room is made. */
export interface ModelHolder {
  mode: LoadingMode;
  /** The models in memory. One in use is `pinned`. */
  held(): readonly Resident[];
  /** Let a model go. False when it did not: it still takes its memory. */
  unload(key: string): Promise<boolean>;
  /** When a model last let go of its memory (epoch ms). */
  freedAt(): number;
  totalMB(): number;
  /** Free memory as last read: the system's figure, and the kernel's own. */
  freeMB(): { system: number; kernel: number };
  /** Read the free memory again. */
  refresh(): Promise<void>;
  /** A fixed limit in place of the phone's own, and of what a load would say. */
  limitMB?: number;
  log?(line: string): void;
}

export interface Room {
  fits: boolean;
  /** The models that went. */
  evicted: string[];
  /** What the model was compared with. */
  budgetMB: number;
  /** The load's own words, when it is the load that refused. */
  why?: string;
}

const readsKernel = ({ type, readsKernelMemory }: Pick<ModelNeed, 'type' | 'readsKernelMemory'>): boolean =>
  type === 'image' || !!readsKernelMemory;
const freeFor = (need: ModelNeed, holder: ModelHolder): number =>
  holder.freeMB()[readsKernel(need) ? 'kernel' : 'system'];

interface Admission {
  totalMB: number;
  mode: LoadingMode;
  dirtyPressure: boolean;
  residentMB: number;
  availableMB: number;
  reserveMB: number | undefined;
}
const admission = ({ totalMB, mode, reserveMB, ...now }: Admission): number =>
  admissionBudgetMB({
    ...now,
    physicalCapMB: modelLimitMB(totalMB, mode),
    floorMB: FLOOR_MB,
    headroomMB: reserveMB ?? dirtyHeadroomMB(totalMB, mode, osHere())
  });

/**
 * What one load is judged on. Weights read from a file page in and out, so the phone's size is their limit. Memory the
 * system can't page out, in this model or in one already loaded, has to fit in what is really free too.
 */
function budgetFor(need: ModelNeed, holder: ModelHolder): number {
  if (holder.limitMB !== undefined) return holder.limitMB;
  const held = holder.held();
  return admission({
    totalMB: holder.totalMB(),
    mode: holder.mode,
    dirtyPressure: hasDirtyPressure(held, need),
    residentMB: held.reduce((sum, { sizeMB }) => sum + sizeMB, 0),
    availableMB: freeFor(need, holder),
    reserveMB: need.reserveMB
  });
}

/** The limit for models whose weights page in and out. */
const sharedLimitMB = (holder: ModelHolder): number =>
  holder.limitMB ?? Math.round(Math.max(FLOOR_MB, modelLimitMB(holder.totalMB(), holder.mode)));

/** Whether a model fits beside everything loaded, with nothing unloaded for it. */
export function fitsBesideOthers(need: Pick<IncomingModel, 'key' | 'sizeMB'>, holder: ModelHolder): boolean {
  const held = holder.held();
  if (held.some(({ key }) => key === need.key)) return true;
  return held.reduce((sum, { sizeMB }) => sum + sizeMB, need.sizeMB) <= sharedLimitMB(holder);
}

/**
 * What a picture model would be given before anyone asks for a picture: at the free memory a phone like this usually
 * has, or at what it has now when that is more. `freeMB` is the free memory that comes from.
 */
export function pictureRoom(
  usual: { totalMB: number; freeMB: number } & Pick<ModelNeed, 'reserveMB'>,
  holder: ModelHolder
): { budgetMB: number; freeMB: number } {
  const { totalMB, reserveMB } = usual;
  const { mode } = holder;
  const budgetMB = Math.max(
    admission({ totalMB, mode, dirtyPressure: true, residentMB: 0, availableMB: usual.freeMB, reserveMB }),
    budgetFor(
      { key: 'image', type: 'image', sizeMB: 0, dirtyMemory: true, ...(reserveMB === undefined ? {} : { reserveMB }) },
      holder
    )
  );
  return { budgetMB, freeMB: budgetMB + (reserveMB ?? dirtyHeadroomMB(totalMB, mode, osHere())) };
}

/** What goes. One that prefers a copy is never refused here: at worst every other model goes, and it is read from its
 *  file. Any other that is over the phone's limit is refused before anything goes. */
function planFor(need: ModelNeed, holder: ModelHolder, singleModel: boolean): EvictionPlan {
  const held = holder.held();
  const within = (budgetMB: number, one = singleModel): EvictionPlan =>
    planEviction(held, need, budgetMB, { singleModel: one });
  const budgetMB = budgetFor(need, holder);
  const judgedHere = need.dirtyMemory || holder.limitMB !== undefined || !need.prefersCopy;
  if (judgedHere) return within(budgetMB);
  if (!need.startsMapped) {
    const copy = within(budgetFor({ ...need, dirtyMemory: true }, holder));
    if (copy.fits) return copy;
  }
  const mapped = within(budgetMB);
  return mapped.fits ? mapped : { ...within(budgetMB, true), fits: true };
}

/** Lets each model go. After one that would not, the rest stay: memory counted as free that is not breaks the load. */
async function letGo(
  models: readonly Resident[],
  holder: ModelHolder
): Promise<{ evicted: string[]; failed: boolean }> {
  const evicted: string[] = [];
  for (const { key } of models) {
    if (!(await holder.unload(key))) return { evicted, failed: true };
    evicted.push(key);
  }
  return { evicted, failed: false };
}

/**
 * The system hands a model's memory back a little later: a clip was refused at 4918 MB just after the unload, on a
 * phone that then had 5252 MB (iPhone 17 Pro Max, 28 Dec 2026).
 */
const FREED = { waitMs: 5000, everyMs: 250 };
/** How far short a model may be and still get there: with the others unloaded, or with what the system hands back. */
const NEAR_MISS_MB = 1024;

/**
 * Reads the free memory until nothing is missing. It gives up a few seconds after a model last went, or, when little is
 * missing, a few seconds from now: one reading says no to memory that is on its way back from work nobody counts here.
 * An Extend was refused at 4.9 GB of 5.0 with nothing loaded, and started 14 seconds later (OnePlus Nord 5, 2 Jan 2027).
 */
async function untilFreed(holder: ModelHolder, missingMB: () => number): Promise<void> {
  const asked = Date.now();
  await holder.refresh();
  const since = (): number => (missingMB() <= NEAR_MISS_MB ? Math.max(asked, holder.freedAt()) : holder.freedAt());
  while (missingMB() > 0 && Date.now() < since() + FREED.waitMs) {
    await new Promise<void>(resolve => setTimeout(resolve, FREED.everyMs));
    await holder.refresh();
  }
}

const ENGINE_OF: Readonly<Partial<Record<ResidentType, EngineType>>> = {
  text: 'chat',
  image: 'image',
  whisper: 'stt',
  tts: 'tts'
};

/**
 * The same app on an iPhone, for a model that needs all of its memory: what is free comes from freeMemory.ts, and a
 * model counts for what its load took when that is more than its estimate. Qwen 3.5 0.8B counted as 2.1 GB and took 3.2,
 * so a second clip in its chat was refused with the model still loaded (iPhone 17 Pro Max, 2 Jan 2027). Elsewhere the
 * estimate stands: what iOS takes back by itself is no reason to unload a model.
 */
function asMeasured(holder: ModelHolder): ModelHolder {
  if (osHere() !== 'ios') return holder;
  let usableMB: number | undefined;
  return {
    ...holder,
    held: () =>
      holder.held().map(model => {
        const type = ENGINE_OF[model.type];
        return { ...model, sizeMB: Math.max(model.sizeMB, ((type && tookOf(type)) ?? 0) / MB) };
      }),
    freeMB: () => ({ ...holder.freeMB(), ...(usableMB === undefined ? {} : { system: usableMB }) }),
    refresh: async () => {
      await holder.refresh();
      const now = await memoryNow();
      usableMB = now && now.available / MB;
    }
  };
}

/**
 * Room for a model that runs alone. Before the others go, their size is only a guess at what they give back: Gemma 4
 * E2B counted as 4317 MB, which admitted a clip against more memory than the app has (iPhone 17 Pro Max, 27 Dec 2026).
 * Nothing goes when even all of it could not make room.
 */
async function roomAlone(need: ModelNeed, holder: ModelHolder): Promise<Room> {
  const free = (): number => Math.round(holder.freeMB().system);
  const others = holder.held().filter(({ key }) => key !== need.key);
  const idle = others.filter(({ pinned }) => !pinned);
  const comesBack = idle.reduce((sum, { sizeMB }) => sum + sizeMB, 0);
  const missing = (freeMB: number): number => need.sizeMB + RUNS_ALONE_MARGIN_MB - freeMB;
  await untilFreed(holder, () => missing(free() + comesBack));
  const atBest = free() + comesBack;
  const say = (rest: string): void =>
    holder.log?.(`makeRoom ${need.key} alone sizeMB=${Math.round(need.sizeMB)} ${rest}`);
  if (!runsAloneFits(atBest, need.sizeMB)) {
    say(`atBestMB=${atBest} fits=false`);
    return { evicted: [], fits: false, budgetMB: atBest - RUNS_ALONE_MARGIN_MB };
  }
  const { evicted, failed } = await letGo(idle, holder);
  if (!failed) await untilFreed(holder, () => missing(free()));
  const after = free();
  const fits = !failed && runsAloneFits(after, need.sizeMB);
  say(`freeAfterUnloadMB=${after} marginMB=${RUNS_ALONE_MARGIN_MB} evicted=[${evicted.join(',')}] fits=${fits}`);
  return { evicted, fits, budgetMB: after - RUNS_ALONE_MARGIN_MB };
}

/**
 * A near miss for a model that unloads the others: they go, if any are left, then the memory is measured. On a OnePlus Nord 5 a clip
 * that needs 5126 MB was refused at 5094 with the chat model counted, and had 5290 once it was gone (28 Dec 2026).
 */
async function unloadThenMeasure(need: ModelNeed, holder: ModelHolder, evict: readonly Resident[]): Promise<Room> {
  const { evicted, failed } = await letGo(evict, holder);
  // One that could not go still takes its part.
  const missing = (): number =>
    holder
      .held()
      .filter(({ key }) => key !== need.key)
      .reduce((sum, { sizeMB }) => sum + sizeMB, need.sizeMB) - budgetFor(need, holder);
  if (!failed) await untilFreed(holder, missing);
  const fits = !failed && missing() <= 0;
  const budgetMB = budgetFor(need, holder);
  holder.log?.(
    `makeRoom ${need.key} near miss sizeMB=${Math.round(need.sizeMB)} budgetAfterUnloadMB=${Math.round(budgetMB)} evicted=[${evicted.join(',')}] fits=${fits}`
  );
  return { evicted, fits, budgetMB };
}

/**
 * What goes for a model that its own load judges. It is asked with just what the plan frees, and when that is too little,
 * with everything idle: nothing goes unless the load says yes to what would really come back.
 */
async function agreedWithLoad(
  need: ModelNeed,
  holder: ModelHolder,
  planned: readonly Resident[]
): Promise<{ evict: readonly Resident[]; why?: string }> {
  const held = holder.held();
  const idle = planEviction(held, need, 0, { singleModel: true }).evict;
  if (!need.refusedAtLoad || idle.length === 0) return { evict: planned };
  const replaced = held.filter(({ key }) => key === need.key);
  const refusal = (going: readonly Resident[]): Promise<string | undefined> | undefined =>
    need.refusedAtLoad?.([...replaced, ...going].reduce((sum, { sizeMB }) => sum + sizeMB, 0));
  if (!(await refusal(planned))) return { evict: planned };
  const why = await refusal(idle);
  return why ? { evict: [], why } : { evict: idle };
}

/** The numbers behind a decision, so a refusal can be explained. */
function explain(need: ModelNeed, holder: ModelHolder, plan: EvictionPlan, budgetMB: number): string {
  const held = holder.held().map(({ key, sizeMB, pinned }) => `${key}:${sizeMB}${pinned ? '(in use)' : ''}`);
  return (
    `makeRoom ${need.key} sizeMB=${need.sizeMB} dirty=${!!need.dirtyMemory} budgetMB=${budgetMB} ` +
    `freeMB=${Math.round(freeFor(need, holder))} totalMB=${Math.round(holder.totalMB())} ` +
    `held=[${held.join(',')}] fits=${plan.fits} evict=[${plan.evict.map(({ key }) => key).join(',')}]`
  );
}

/**
 * Make room for a model. Nothing goes for one that would not fit anyway. `force`: the person loads it all the same, so
 * everything else goes and it is never refused.
 */
export async function makeRoom(need: ModelNeed, holder: ModelHolder, { force = false } = {}): Promise<Room> {
  if (need.runsAlone && !force) return roomAlone(need, asMeasured(holder));
  await holder.refresh();
  const budgetMB = budgetFor(need, holder);
  const plan = planFor(need, holder, holder.mode === 'conservative' || force || !!need.unloadsOthers);
  holder.log?.(explain(need, holder, plan, budgetMB) + (force ? ' forced' : ''));
  let going: readonly Resident[] = plan.evict;
  if (!force) {
    // A larger share is safe for weights the system can page out, not for memory it can't: that keeps the usual limit.
    const overCeiling = exceedsDirtyCeiling(holder.held(), need, plan, modelLimitMB(holder.totalMB()));
    const nearMiss = !!need.unloadsOthers && need.sizeMB - budgetMB <= NEAR_MISS_MB;
    if (!plan.fits && !overCeiling && nearMiss) return unloadThenMeasure(need, holder, plan.evict);
    if (!plan.fits || overCeiling) return { evicted: [], fits: false, budgetMB };
    const { evict, why } = await agreedWithLoad(need, holder, plan.evict);
    if (why) {
      holder.log?.(`makeRoom ${need.key} would not load with the others gone: ${why}`);
      return { evicted: [], fits: false, budgetMB, why };
    }
    going = evict;
  }
  const { evicted, failed } = await letGo(going, holder);
  return { evicted, fits: !failed, budgetMB };
}
