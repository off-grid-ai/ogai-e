// Which models stay in memory together, and what goes when another one has to fit: the one rule for a phone and a
// computer. Pure and deterministic; whoever holds the models does the loading and the unloading.
//
// A device cannot hold every model at once. Models load lazily, on first use. Before a model
// loads, the others stay resident while they all fit the memory budget; only when the incoming
// model does not fit is a resident evicted, ONE AT A TIME:
//  - lowest priority first (text is kept longest, then image, then the task specialists, then the
//    speech, TTS and embedding sidecars, then pinned helpers), then least recently used;
//  - a sidecar coming in may only reclaim memory from other sidecars, never from a generation
//    model (that would break an answer in progress);
//  - pinned residents and the incoming model itself are never evicted.
// Text and image models stay side by side when they fit; nothing forces one out for the other.
//
// Explicit options for platforms that need them:
//  - `singleModel`: keep one model at a time (evict every evictable resident);
//  - `dirtyMemory`: weights in memory the OS cannot page out (Core ML or ONNX image models). While
//    any is involved, a load is also bounded by live free memory (`admissionBudgetMB`), and dirty
//    models together must stay under a ceiling (`exceedsDirtyCeiling`).

export type ResidentType =
  'text' | 'image' | 'video' | 'whisper' | 'tts' | 'classifier' | 'embedding' | 'grounding' | 'decision';

export interface Resident {
  /** Unique id (a model id, or an engine id when one engine holds one model at a time). */
  key: string;
  type: ResidentType;
  /** Approximate resident memory cost in MB. */
  sizeMB: number;
  /** Never evicted (e.g. a small always-on classifier). */
  pinned?: boolean;
  /** Epoch ms of last use, for least-recently-used order. */
  lastUsedAt: number;
  /** Its memory cannot be paged out (Core ML or ONNX image weights), unlike memory-mapped GGUF. */
  dirtyMemory?: boolean;
  /** The model in this slot, when the key names a slot ("text") rather than a model. */
  modelId?: string;
}

export interface IncomingModel {
  key: string;
  type: ResidentType;
  sizeMB: number;
  /** Its memory cannot be paged out (see Resident.dirtyMemory). */
  dirtyMemory?: boolean;
  /** The model wanted in this slot (see Resident.modelId). */
  modelId?: string;
}

export interface EvictionPlan {
  /** Residents to unload, in eviction order. */
  evict: Resident[];
  /** Whether the incoming model fits the budget after these evictions. */
  fits: boolean;
  freedMB: number;
}

/** Speech, TTS and the embedding model are small sidecars. */
export const SIDECAR_TYPES: ReadonlySet<ResidentType> = new Set<ResidentType>(['whisper', 'tts', 'embedding']);

// What to KEEP: text highest, then image, then the task specialists, then the sidecars, then
// pinned helpers. Eviction takes the lowest first.
const PRIORITY: Record<ResidentType, number> = {
  text: 4,
  image: 3,
  // A video model holds as much memory as an image model and is kept as long.
  video: 3,
  grounding: 2,
  decision: 2,
  whisper: 1,
  tts: 1,
  embedding: 1,
  classifier: 0
};

/**
 * The single rule for "which resident to evict next": lowest priority, then least recently used,
 * honouring pinned residents and the sidecar restriction. Undefined when nothing is evictable.
 */
export function selectEvictionVictim(
  current: readonly Resident[],
  incoming: IncomingModel,
  isEvicted: (resident: Resident) => boolean
): Resident | undefined {
  const incomingIsSidecar = SIDECAR_TYPES.has(incoming.type);
  return current
    .filter(
      resident =>
        !resident.pinned &&
        resident.key !== incoming.key &&
        !isEvicted(resident) &&
        (!incomingIsSidecar || SIDECAR_TYPES.has(resident.type))
    )
    .sort((a, b) => {
      const pa = PRIORITY[a.type] ?? 0;
      const pb = PRIORITY[b.type] ?? 0;
      if (pa !== pb) return pa - pb;
      return a.lastUsedAt - b.lastUsedAt;
    })[0];
}

/**
 * Plan which residents to evict so `incoming` fits within `budgetMB`. Keeps as many models
 * co-resident as the budget allows. `singleModel` evicts every evictable resident instead (give
 * one model all the memory).
 */
export function planEviction(
  current: readonly Resident[],
  incoming: IncomingModel,
  budgetMB: number,
  opts?: { singleModel?: boolean }
): EvictionPlan {
  const evict: Resident[] = [];
  const isEvicted = (resident: Resident): boolean => evict.some(e => e.key === resident.key);
  // Already loaded only when the slot holds this very model. A different model in the same slot
  // replaces it: the old one's memory comes back (usedMB leaves the slot out) and the new one
  // pays its full size. Matching the slot alone charged a swap 0 MB, so any size passed.
  const alreadyResident = current.some(
    resident =>
      resident.key === incoming.key && (incoming.modelId === undefined || resident.modelId === incoming.modelId)
  );
  const usedMB = (): number =>
    current
      .filter(resident => resident.key !== incoming.key && !isEvicted(resident))
      .reduce((sum, resident) => sum + resident.sizeMB, 0);
  const incomingCostMB = alreadyResident ? 0 : incoming.sizeMB;

  if (opts?.singleModel) {
    for (
      let victim = selectEvictionVictim(current, incoming, isEvicted);
      victim;
      victim = selectEvictionVictim(current, incoming, isEvicted)
    ) {
      evict.push(victim);
    }
  } else {
    while (usedMB() + incomingCostMB > budgetMB) {
      const victim = selectEvictionVictim(current, incoming, isEvicted);
      if (!victim) break;
      evict.push(victim);
    }
  }
  return {
    evict,
    fits: usedMB() + incomingCostMB <= budgetMB,
    freedMB: evict.reduce((sum, resident) => sum + resident.sizeMB, 0)
  };
}

/**
 * The memory budget for resident models from LIVE memory: what the residents hold now plus what
 * the system can still give, less a headroom kept for the OS and the person's other apps.
 * Live, not total: a 32 GB machine running a browser, a VM and an IDE does not have 32 GB to give.
 */
export function liveBudgetMB(input: { residentMB: number; availableMB: number; headroomMB: number }): number {
  return Math.max(0, input.residentMB + input.availableMB - input.headroomMB);
}

/**
 * Live memory a dirty load leaves free, by platform, phone size and load policy. On Android a fixed
 * 1 GB on top of a 2.8 GB clip refused a 12 GB phone with 3.8 GB available, so a large Android phone
 * keeps less back. iOS keeps the full margin: an iPhone 17 Pro Max was killed for page shortage
 * while iOS still reported several GB free.
 */
export function dirtyHeadroomMB(
  totalMB: number,
  policy: 'conservative' | 'balanced' | 'aggressive',
  platform: string
): number {
  const large = platform === 'android' && totalMB >= 10 * 1024;
  if (policy === 'aggressive') return large ? 384 : 512;
  return large ? 512 : 1024;
}

/**
 * Room a model that runs alone keeps free above its own peak estimate. The estimate already sits above
 * every stage measured: on an iPhone 17 Pro Max (27 Dec 2026) three Wan 2.2 Turbo clips rose 4843, 4650
 * and 4559 MB above the app's footprint at their start, against an estimate of 4963 MB. With this margin
 * a clip starts only with 184 MB or more free above the worst rise measured; after the chat model
 * unloads the phone had 5046 to 5147 MB free, so the normal clip runs without "Run anyway".
 */
export const RUNS_ALONE_MARGIN_MB = 64;

/**
 * Whether a model that runs alone fits in `availableMB`: the process's real headroom (iOS
 * os_proc_available_memory), read once every other model of ours is unloaded. Before that, the
 * resident's registered size is only a guess at what its unload frees, so the check runs after it.
 */
export function runsAloneFits(availableMB: number, sizeMB: number): boolean {
  return sizeMB + RUNS_ALONE_MARGIN_MB <= availableMB;
}

/** Whether `incoming` fits beside every resident without evicting anything. */
export function fitsWithoutEviction(
  current: readonly Resident[],
  incoming: Pick<IncomingModel, 'key' | 'sizeMB'>,
  budgetMB: number
): boolean {
  if (current.some(resident => resident.key === incoming.key)) return true;
  const usedMB = current.reduce((sum, resident) => sum + resident.sizeMB, 0);
  return usedMB + incoming.sizeMB <= budgetMB;
}

/** Whether unpageable memory is involved in this load: the incoming model, or any resident. */
export function hasDirtyPressure(current: readonly Resident[], incoming: IncomingModel): boolean {
  return !!incoming.dirtyMemory || current.some(resident => resident.dirtyMemory);
}

/**
 * The budget one load is admitted against. Memory-mapped weights page in and out freely, so
 * without dirty pressure the platform's physical cap is the limit, floored so a small model
 * always loads. With dirty pressure the load must also fit live memory (`liveBudgetMB`), with no
 * floor: at critically low free memory even a small dirty load waits.
 */
export function admissionBudgetMB(input: {
  physicalCapMB: number;
  floorMB: number;
  dirtyPressure: boolean;
  residentMB: number;
  availableMB: number;
  headroomMB: number;
}): number {
  if (!input.dirtyPressure) return Math.round(Math.max(input.floorMB, input.physicalCapMB));
  return Math.round(Math.min(input.physicalCapMB, liveBudgetMB(input)));
}

/**
 * Whether a dirty incoming model, with the dirty residents the plan keeps, goes over `ceilingMB`.
 * A larger total budget is safe for pageable weights but not for memory the OS cannot page out.
 * An incoming model that replaces its own resident entry is counted once.
 */
export function exceedsDirtyCeiling(
  current: readonly Resident[],
  incoming: IncomingModel,
  plan: EvictionPlan,
  ceilingMB: number
): boolean {
  if (!incoming.dirtyMemory) return false;
  const keptDirtyMB = current
    .filter(
      resident =>
        resident.dirtyMemory &&
        resident.key !== incoming.key &&
        !plan.evict.some(evicted => evicted.key === resident.key)
    )
    .reduce((sum, resident) => sum + resident.sizeMB, 0);
  return incoming.sizeMB + keptDirtyMB > ceilingMB;
}

/** What to free when the OS warns of low memory: idle sidecars, which are small and quick to
 *  reload. Generation models and pinned (or in-use) residents stay. */
export function memoryWarningVictims(current: readonly Resident[]): Resident[] {
  return current.filter(resident => !resident.pinned && SIDECAR_TYPES.has(resident.type));
}

/** Devices with at most this much memory free idle speech recognition while a reply generates. */
export const SMALL_DEVICE_MAX_MB = 6 * 1024;

/** Whether idle speech recognition is freed for a generation turn on a device of this size. */
export function freesIdleSpeechForGeneration(totalMB: number): boolean {
  return totalMB <= SMALL_DEVICE_MAX_MB;
}

/** Share of RAM a phone gives its models: half of a 4 GB phone, 60% of a 6-8 GB phone, and 70% from 12 GB up (78% on an
 *  iPhone, which holds the increased-memory entitlement). */
export function phoneLoaderShare(ramGb: number, platform: 'ios' | 'android'): number {
  if (ramGb <= 4) return 0.5;
  if (ramGb <= 8) return 0.6;
  return platform === 'ios' ? 0.78 : 0.7;
}
