// The OGAI-E scheduler: many requests at once, each on the first lane (engine × device) that can take it.
//
// Patterns taken from the engines and gateways that already do this well:
// - llama.cpp server: a lane has N slots; a request gets the lowest free slot and its id is reported. A shared KV
//   pool also caps the tokens running requests may hold together (limiterCanStart).
// - vLLM: a waiting queue in priority order, and no skipping ahead of a request that waits for memory, so a big
//   model is never starved by small ones.
// - Ollama: a bounded queue (the overflow is told "busy, retry"), and a model that does not fit next to what is
//   loaded waits for an idle one to be unloaded, oldest first.
// - LiteLLM: several replicas of one deployment (GPUs, nodes) are picked least-busy first.
//
// Runtime-agnostic on purpose: no Node APIs, no DOM types. The clock and timers are injected (both optional), the
// cancel signal is anything shaped like AbortSignal, and the host does the real loading and unloading.
import type { EngineDevice, EngineRuntime, EngineType } from '../engine/contract';
import type { RouteStep } from '../engine/route';
import { engineCapacity } from './capacity';
import { limiterCanStart, limiterQueueDepth, LIMITER_RETRY_AFTER_SECONDS } from '../gateway-concurrency';

export type Priority = 'interactive' | 'default' | 'batch';
export const PRIORITIES: readonly Priority[] = ['interactive', 'default', 'batch'];
const RANK: Record<Priority, number> = { interactive: 0, default: 1, batch: 2 };

/** A waiting request moves up one priority after this long, so batch work is never starved. */
export const DEFAULT_AGING_MS = 30_000;
/** Waiters the whole scheduler keeps before it answers 503 (Ollama's OLLAMA_MAX_QUEUE default). */
export const DEFAULT_MAX_QUEUED = 512;
/** A lane keeps waiters up to about this much expected work, from its measured service time. */
export const DEFAULT_QUEUE_WAIT_BUDGET_MS = 30_000;

/** One engine on one device: llama.cpp on cuda:0, sd.cpp on metal, whisper.cpp on the CPU, a vLLM node. */
export interface LaneSpec {
  /** Unique: 'llama.cpp@cuda:0', 'vllm@g2'. */
  id: string;
  runtime: EngineRuntime;
  device: EngineDevice;
  /** Requests it runs at once (engineCapacity). */
  capacity: number;
  /** The kinds of request it serves. Unset: every kind its runtime runs on this device. */
  types?: readonly EngineType[];
  /** The memory it loads models into: lanes on one GPU, or on Apple's unified memory, share one pool. */
  pool?: string;
  /** The machine it runs on, when the host spreads work over several. */
  node?: string;
  /** Waiters kept for this lane before it answers 429. Default: as many as fit the wait budget at the lane's
   *  measured speed (never fewer than four turns of every slot); before the first request finishes, only the
   *  scheduler-wide bound applies. */
  maxQueued?: number;
  /** Tokens the running requests may hold together (llama-server's unified KV pool). */
  tokenBudget?: number;
}

export interface PoolSpec {
  id: string;
  /** Memory models may use here, in bytes. */
  bytes: number;
}

/** A model loaded in a lane, as the scheduler accounts for it. */
export interface ResidentModel {
  lane: string;
  model: string;
  bytes: number;
  /** Requests running on it now. */
  active: number;
  lastUsed: number;
}

/** Shaped like AbortSignal, so the router needs no DOM or Node types. */
export interface SignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface TimersLike {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SchedulerOptions {
  lanes?: readonly LaneSpec[];
  pools?: readonly PoolSpec[];
  /** The lane for a step no lane was declared for. Default: one lane per kind, runtime and device, with the
   *  engine's own capacity (engineCapacity; give `totalRamGb` for the speech engines). */
  laneFor?: (step: RouteStep, type: EngineType | undefined) => LaneSpec | undefined;
  /** RAM on this machine, for the default lanes of engines that run one process per request. */
  totalRamGb?: number;
  now?: () => number;
  /** Default: the global setTimeout when there is one. null, or none: maxWaitMs and spillAfterMs are checked
   *  whenever the queue moves (an embedded JS engine with no timers). */
  timers?: TimersLike | null;
  /** How long a request waits for its first-choice device before it may move to the next one. Default 0. */
  spillAfterMs?: number;
  agingMs?: number;
  maxQueued?: number;
  /** Expected wait a lane may queue before it answers 429. Default 30 s. */
  queueWaitBudgetMs?: number;
  /** Unload a model the scheduler evicted to make room. Awaited before the request that needed the room starts. */
  unload?: (model: ResidentModel) => Promise<void> | void;
}

export interface AcquireRequest {
  /** The plan's steps, fastest first (planRoute). */
  steps: readonly RouteStep[];
  /** The kind of request: picks lanes that serve it, and sizes a default lane. */
  type?: EngineType;
  /** Move to a later step when the first is busy. Default true. */
  allowFallbacks?: boolean;
  /** The model id, for memory accounting. Without it no model is loaded or evicted. */
  model?: string;
  /** Who is asking (an API key, a user): callers share each priority fairly. */
  caller?: string;
  priority?: Priority;
  /** Tokens this request may hold (chatRequestTokens), for lanes with a token budget. */
  tokens?: number;
  signal?: SignalLike;
  /** Give up waiting after this long with a 503. Default: wait (the bounded queue is the backpressure). */
  maxWaitMs?: number;
}

/** A moved request, shaped like ran_on.fallback_from. */
export interface BusyMove {
  runtime: EngineRuntime;
  device: EngineDevice;
  reason: string;
}

/** A granted slot. Call release() when the request ends, however it ends. */
export interface Lease {
  lane: LaneSpec;
  step: RouteStep;
  /** The step's index in the request's steps. */
  stepIndex: number;
  slot: number;
  queued_ms: number;
  /** Earlier steps skipped because they were busy. */
  moved: BusyMove[];
  /** The model had to be loaded on this lane (it was not resident). */
  loaded: boolean;
  /** Models unloaded to make room for this one. */
  evicted: { lane: string; model: string; bytes: number }[];
  release(): void;
}

/** The request was refused or gave up: status 429 (this engine's queue is full) or 503 (the server is busy). */
export class SchedulerBusyError extends Error {
  constructor(
    message: string,
    readonly status: 429 | 503,
    readonly retryAfterSeconds: number,
    readonly code: 'queue-full' | 'server-busy' | 'wait-expired' | 'draining' | 'too-big'
  ) {
    super(message);
    this.name = 'SchedulerBusyError';
  }
}

/** The caller cancelled while waiting. */
export class SchedulerCancelledError extends Error {
  constructor() {
    super('cancelled while waiting');
    this.name = 'AbortError';
  }
}

export interface LaneSnapshot {
  id: string;
  runtime: EngineRuntime;
  device: EngineDevice;
  node?: string;
  capacity: number;
  active: number;
  queued: number;
  slots: boolean[];
  /** Mean time a request held a slot here, in ms (recent requests weigh more). */
  serviceMs?: number;
  residents: { model: string; bytes: number; active: number }[];
}

export interface SchedulerSnapshot {
  lanes: LaneSnapshot[];
  pools: { id: string; bytes: number; used: number }[];
  queued: number;
  active: number;
}

interface Lane {
  spec: LaneSpec;
  slots: boolean[];
  active: number;
  activeTokens: number;
  serviceMs?: number;
}

interface Candidate {
  step: RouteStep;
  index: number;
  lanes: Lane[];
}

interface Waiter {
  seq: number;
  req: AcquireRequest;
  caller: string;
  rank: number;
  candidates: Candidate[];
  allowFallbacks: boolean;
  enqueuedAt: number;
  resolve: (lease: Lease) => void;
  reject: (error: Error) => void;
  onAbort?: () => void;
  timers: unknown[];
}

interface Placement {
  candidate: Candidate;
  lane: Lane;
  evict: ResidentModel[];
  loads: boolean;
}

/** Why a request cannot start now: no free slot, or memory that is not free yet. */
type Blocked = { memory: string | undefined };

const EWMA = 0.2;

/** A file size the plan actually knows (unsized models carry 0). */
const sized = (bytes: number): boolean => Number.isFinite(bytes) && bytes > 0;

export class Scheduler {
  private readonly lanes = new Map<string, Lane>();
  private readonly pools = new Map<string, PoolSpec>();
  private readonly residents = new Map<string, ResidentModel>();
  private readonly queue: Waiter[] = [];
  private readonly lastServed = new Map<string, number>();
  private readonly now: () => number;
  private readonly timers?: TimersLike;
  private readonly spillAfterMs: number;
  private readonly agingMs: number;
  private readonly maxQueued: number;
  private readonly queueWaitBudgetMs: number;
  private seq = 0;
  private serveCount = 0;
  private pumping = false;
  private draining = false;
  private drained: (() => void)[] = [];

  constructor(private readonly options: SchedulerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.timers = options.timers === null ? undefined : (options.timers ?? defaultTimers());
    this.spillAfterMs = options.spillAfterMs ?? 0;
    this.agingMs = options.agingMs ?? DEFAULT_AGING_MS;
    this.maxQueued = options.maxQueued ?? DEFAULT_MAX_QUEUED;
    this.queueWaitBudgetMs = options.queueWaitBudgetMs ?? DEFAULT_QUEUE_WAIT_BUDGET_MS;
    for (const pool of options.pools ?? []) this.pools.set(pool.id, pool);
    for (const lane of options.lanes ?? []) this.addLane(lane);
  }

  /** Add a lane (a GPU came up, a node joined), or change one's capacity: waiters move at once. */
  addLane(spec: LaneSpec): void {
    const old = this.lanes.get(spec.id);
    const capacity = Math.max(1, Math.floor(spec.capacity));
    const slots = Array.from({ length: Math.max(capacity, old?.slots.length ?? 0) }, (_, i) => old?.slots[i] ?? false);
    this.lanes.set(spec.id, {
      spec: { ...spec, capacity },
      slots,
      active: old?.active ?? 0,
      activeTokens: old?.activeTokens ?? 0,
      serviceMs: old?.serviceMs
    });
    this.pump();
  }

  /** Wait for a slot on the best lane the request's steps allow, or be refused at once with a clear reason. */
  acquire(req: AcquireRequest): Promise<Lease> {
    if (req.signal?.aborted) return Promise.reject(new SchedulerCancelledError());
    if (this.draining) {
      return Promise.reject(
        new SchedulerBusyError('the server is shutting down', 503, LIMITER_RETRY_AFTER_SECONDS, 'draining')
      );
    }
    const candidates = this.candidates(req);
    if (!candidates.length) {
      return Promise.reject(new SchedulerBusyError('no lane can hold this model', 503, 0, 'too-big'));
    }
    return new Promise<Lease>((resolve, reject) => {
      const waiter: Waiter = {
        seq: this.seq++,
        req,
        caller: req.caller ?? '',
        rank: RANK[req.priority ?? 'default'],
        candidates,
        allowFallbacks: req.allowFallbacks !== false,
        enqueuedAt: this.now(),
        resolve,
        reject,
        timers: []
      };
      // Every arrival takes its place in the order and the queue moves once: a free slot starts it at once, unless
      // someone of equal or higher priority already waits for that lane. Still waiting past the bound: refused.
      const refusal = this.admission(waiter);
      this.enqueue(waiter);
      this.pump();
      if (refusal && this.queue.includes(waiter)) this.remove(waiter, refusal);
    });
  }

  /** Stop taking new requests (503) and resolve once everything running has finished. Waiters still run. */
  drain(): Promise<void> {
    this.draining = true;
    if (!this.queue.length && this.activeCount() === 0) return Promise.resolve();
    return new Promise(resolve => this.drained.push(resolve));
  }

  snapshot(): SchedulerSnapshot {
    const lanes = [...this.lanes.values()].map(lane => ({
      id: lane.spec.id,
      runtime: lane.spec.runtime,
      device: lane.spec.device,
      ...(lane.spec.node ? { node: lane.spec.node } : {}),
      capacity: lane.spec.capacity,
      active: lane.active,
      queued: this.queue.filter(w => this.home(w) === lane).length,
      slots: [...lane.slots],
      ...(lane.serviceMs !== undefined ? { serviceMs: Math.round(lane.serviceMs) } : {}),
      residents: [...this.residents.values()]
        .filter(r => r.lane === lane.spec.id)
        .map(r => ({ model: r.model, bytes: r.bytes, active: r.active }))
    }));
    const pools = [...this.pools.values()].map(p => ({ id: p.id, bytes: p.bytes, used: this.poolUsed(p.id) }));
    return { lanes, pools, queued: this.queue.length, active: this.activeCount() };
  }

  // ─── Lanes for a request ────────────────────────────────────────────────────

  private laneFor(step: RouteStep, type: EngineType | undefined): Lane[] {
    const serves = (l: Lane) => !type || !l.spec.types || l.spec.types.includes(type);
    const found = [...this.lanes.values()].filter(
      l => l.spec.runtime === step.runtime && l.spec.device === step.device && serves(l)
    );
    if (found.length) return found;
    const spec = this.options.laneFor?.(step, type) ?? this.defaultLane(step, type);
    this.addLane(spec);
    return [this.lanes.get(spec.id)!];
  }

  private defaultLane(step: RouteStep, type: EngineType | undefined): LaneSpec {
    const { capacity } = type
      ? engineCapacity({ runtime: step.runtime, type, device: step.device, totalRamGb: this.options.totalRamGb })
      : { capacity: 1 };
    return {
      id: type ? `${type}:${step.runtime}@${step.device}` : `${step.runtime}@${step.device}`,
      runtime: step.runtime,
      device: step.device,
      capacity,
      ...(type ? { types: [type] } : {})
    };
  }

  /** Each step with the lanes that run it; a lane whose pool can never hold the model is left out. */
  private candidates(req: AcquireRequest): Candidate[] {
    const steps = req.allowFallbacks === false ? req.steps.slice(0, 1) : req.steps;
    return steps
      .map((step, index) => ({
        step,
        index,
        lanes: this.laneFor(step, req.type).filter(l => this.canEverHold(l, req.model, step.bytes))
      }))
      .filter(c => c.lanes.length > 0);
  }

  private canEverHold(lane: Lane, model: string | undefined, bytes: number): boolean {
    const pool = lane.spec.pool !== undefined ? this.pools.get(lane.spec.pool) : undefined;
    return !model || !pool || !sized(bytes) || bytes <= pool.bytes;
  }

  /** The lane a waiter is counted against: its first choice. */
  private home(w: Waiter): Lane {
    return w.candidates[0].lanes[0];
  }

  // ─── Admission and backpressure ─────────────────────────────────────────────

  private admission(w: Waiter): SchedulerBusyError | undefined {
    if (this.queue.length >= this.maxQueued) {
      return new SchedulerBusyError(
        `${this.queue.length} requests are already waiting`,
        503,
        this.retryAfter(this.home(w)),
        'server-busy'
      );
    }
    const candidates = w.allowFallbacks ? w.candidates : w.candidates.slice(0, 1);
    const room = candidates.some(c => {
      const capacity = c.lanes.reduce((n, l) => n + l.spec.capacity, 0);
      const limit = c.lanes.reduce((n, l) => n + this.queueLimit(l), 0);
      const waiting = this.queue.filter(q => c.lanes.includes(this.home(q))).length;
      return capacity > 0 && waiting < limit;
    });
    if (room) return undefined;
    const lane = this.home(w);
    return new SchedulerBusyError(
      `${lane.spec.runtime} on ${lane.spec.device} is full: ${lane.active} running, ${this.queue.filter(q => this.home(q) === lane).length} waiting`,
      429,
      this.retryAfter(lane),
      'queue-full'
    );
  }

  /** Waiters a lane keeps: its own bound, else the wait budget at its measured speed (an embeddings lane that
   *  answers in 25 ms keeps far more than a picture lane), else no lane bound until it has measured one. */
  private queueLimit(lane: Lane): number {
    if (lane.spec.maxQueued !== undefined) return lane.spec.maxQueued;
    if (lane.serviceMs === undefined) return Number.POSITIVE_INFINITY;
    const byTime = Math.floor((this.queueWaitBudgetMs / Math.max(1, lane.serviceMs)) * lane.spec.capacity);
    return Math.max(limiterQueueDepth(lane.spec.capacity), byTime);
  }

  /** Seconds until a slot is likely free: the lane's mean service time × the waiters ahead per slot. */
  private retryAfter(lane: Lane): number {
    if (lane.serviceMs === undefined) return LIMITER_RETRY_AFTER_SECONDS;
    const ahead = this.queue.filter(q => this.home(q) === lane).length;
    return Math.max(1, Math.ceil((lane.serviceMs * (ahead / lane.spec.capacity + 1)) / 1000));
  }

  private enqueue(w: Waiter): void {
    this.queue.push(w);
    if (w.req.signal) {
      w.onAbort = () => this.remove(w, new SchedulerCancelledError());
      w.req.signal.addEventListener('abort', w.onAbort);
    }
    const spill = w.allowFallbacks && w.candidates.length > 1 && this.spillAfterMs > 0 ? this.spillAfterMs : undefined;
    for (const ms of [w.req.maxWaitMs, spill]) {
      if (ms !== undefined && ms > 0) this.wakeAt(w, w.enqueuedAt + ms);
    }
  }

  /** Move the queue once the clock reaches deadline. A timer can fire a little early by the clock, so it re-arms. */
  private wakeAt(w: Waiter, deadline: number): void {
    const timers = this.timers;
    if (!timers) return;
    const left = deadline - this.now();
    if (left <= 0) {
      this.pump();
      return;
    }
    const recheck = () => {
      if (this.queue.includes(w)) this.wakeAt(w, deadline);
    };
    w.timers.push(timers.setTimeout(recheck, Math.ceil(left)));
  }

  /** Take a waiter out of the queue; with an error, refuse it and let the queue move. */
  private remove(w: Waiter, error?: Error): void {
    const i = this.queue.indexOf(w);
    if (i < 0) return;
    this.queue.splice(i, 1);
    if (w.onAbort) w.req.signal?.removeEventListener('abort', w.onAbort);
    for (const t of w.timers.splice(0)) this.timers?.clearTimeout(t);
    if (error) {
      w.reject(error);
      this.pump();
    }
  }

  // ─── Order: priority with aging, then fair across callers, then arrival ─────

  private ordered(now: number): Waiter[] {
    const rank = (w: Waiter) => Math.max(0, w.rank - Math.floor((now - w.enqueuedAt) / this.agingMs));
    const turn = new Map<Waiter, number>();
    const seen = new Map<string, number>();
    for (const w of [...this.queue].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq)) {
      const key = `${rank(w)}|${w.caller}`;
      const n = seen.get(key) ?? 0;
      turn.set(w, n);
      seen.set(key, n + 1);
    }
    return [...this.queue].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        turn.get(a)! - turn.get(b)! ||
        (this.lastServed.get(a.caller) ?? -1) - (this.lastServed.get(b.caller) ?? -1) ||
        a.seq - b.seq
    );
  }

  // ─── Placement ──────────────────────────────────────────────────────────────

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      let started = true;
      while (started && this.queue.length) {
        started = false;
        const now = this.now();
        const blocked = new Set<Lane>();
        const reservedPools = new Set<string>();
        for (const w of this.ordered(now)) {
          if (w.req.maxWaitMs !== undefined && now - w.enqueuedAt >= w.req.maxWaitMs) {
            this.remove(w);
            w.reject(
              new SchedulerBusyError(
                `waited ${now - w.enqueuedAt} ms for a slot`,
                503,
                this.retryAfter(this.home(w)),
                'wait-expired'
              )
            );
            started = true;
            break;
          }
          if (this.tryStart(w, blocked, reservedPools, now)) {
            started = true;
            break;
          }
        }
      }
    } finally {
      this.pumping = false;
    }
    this.checkDrained();
  }

  /**
   * Start the waiter on the first lane that has a free slot and room for its model. A later step is used only when
   * fallbacks are on and it has waited spillAfterMs. A waiter held back by memory reserves its pool for the rest of
   * this pass, so smaller requests behind it cannot take the memory it is waiting for (vLLM's no-skip rule); requests
   * whose model is already loaded still pass. Lanes a higher waiter is stuck on are marked blocked for the waiters
   * after it, so priority and fairness hold.
   */
  private tryStart(w: Waiter, blocked: Set<Lane>, reservedPools: Set<string>, now: number): boolean {
    const spill = w.allowFallbacks && now - w.enqueuedAt >= this.spillAfterMs;
    const allowed = spill ? w.candidates : w.candidates.slice(0, 1);
    const moved: BusyMove[] = [];
    const held: { candidate: Candidate; why: Blocked }[] = [];
    for (const candidate of allowed) {
      const placement = this.place(w, candidate, blocked, reservedPools);
      if ('lane' in placement) {
        this.remove(w);
        this.start(w, placement, moved, now);
        return true;
      }
      held.push({ candidate, why: placement });
      moved.push(this.busyMove(w, candidate, placement));
    }
    for (const { candidate, why } of held) {
      if (why.memory) reservedPools.add(why.memory);
      else for (const lane of candidate.lanes) blocked.add(lane);
    }
    return false;
  }

  private busyMove(w: Waiter, c: Candidate, why: Blocked): BusyMove {
    const lane = c.lanes[0];
    const waiting = this.queue.filter(q => q !== w && c.lanes.includes(this.home(q))).length;
    const reason = why.memory
      ? `${c.step.runtime} on ${c.step.device} had no free memory for the model (${why.memory} is full)`
      : `${c.step.runtime} on ${c.step.device} was busy (${c.lanes.reduce((n, l) => n + l.active, 0)}/${c.lanes.reduce((n, l) => n + l.spec.capacity, 0)} running, ${waiting} waiting)`;
    return { runtime: lane.spec.runtime, device: lane.spec.device, reason };
  }

  /** The best lane of one step: a free slot, the model already loaded there first, then least busy (LiteLLM). */
  private place(w: Waiter, c: Candidate, blocked: Set<Lane>, reservedPools: Set<string>): Placement | Blocked {
    const model = w.req.model;
    const resident = (l: Lane) => (model ? this.residents.has(`${l.spec.id}|${model}`) : false);
    const free = c.lanes
      .filter(l => !blocked.has(l) && l.active < l.spec.capacity)
      .filter(l =>
        limiterCanStart({
          active: l.active,
          capacity: l.spec.capacity,
          exclusive: false,
          tokenBudget: l.spec.tokenBudget,
          activeTokens: l.activeTokens,
          requestTokens: w.req.tokens
        })
      )
      .sort(
        (a, b) => Number(resident(b)) - Number(resident(a)) || a.active / a.spec.capacity - b.active / b.spec.capacity
      );
    let memory: string | undefined;
    for (const lane of free) {
      if (
        resident(lane) ||
        !model ||
        !sized(c.step.bytes) ||
        lane.spec.pool === undefined ||
        !this.pools.has(lane.spec.pool)
      ) {
        return { candidate: c, lane, evict: [], loads: Boolean(model) && !resident(lane) };
      }
      if (reservedPools.has(lane.spec.pool)) {
        memory = lane.spec.pool;
        continue;
      }
      const evict = this.makeRoom(lane.spec.pool, c.step.bytes);
      if (evict) return { candidate: c, lane, evict, loads: true };
      memory = lane.spec.pool;
    }
    return { memory };
  }

  private poolUsed(pool: string): number {
    let used = 0;
    for (const r of this.residents.values()) if (this.lanes.get(r.lane)?.spec.pool === pool) used += r.bytes;
    return used;
  }

  /** The idle models to unload, oldest first, so `bytes` fit in the pool; undefined when they cannot fit yet. */
  private makeRoom(pool: string, bytes: number): ResidentModel[] | undefined {
    const size = this.pools.get(pool)!.bytes;
    let free = size - this.poolUsed(pool);
    if (bytes <= free) return [];
    const idle = [...this.residents.values()]
      .filter(r => r.active === 0 && this.lanes.get(r.lane)?.spec.pool === pool)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    const evict: ResidentModel[] = [];
    for (const r of idle) {
      evict.push(r);
      free += r.bytes;
      if (bytes <= free) return evict;
    }
    return undefined;
  }

  // ─── Start and release ──────────────────────────────────────────────────────

  private start(w: Waiter, p: Placement, moved: BusyMove[], now: number): void {
    const { lane, candidate } = p;
    const slot = lane.slots.findIndex(busy => !busy);
    lane.slots[slot] = true;
    lane.active += 1;
    const tokens = w.req.tokens ?? 0;
    lane.activeTokens += tokens;
    this.lastServed.set(w.caller, this.serveCount++);
    for (const r of p.evict) this.residents.delete(`${r.lane}|${r.model}`);
    const model = w.req.model;
    let resident: ResidentModel | undefined;
    if (model) {
      const key = `${lane.spec.id}|${model}`;
      resident = this.residents.get(key) ?? {
        lane: lane.spec.id,
        model,
        bytes: sized(candidate.step.bytes) ? candidate.step.bytes : 0,
        active: 0,
        lastUsed: now
      };
      resident.active += 1;
      resident.lastUsed = now;
      this.residents.set(key, resident);
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      lane.slots[slot] = false;
      lane.active -= 1;
      lane.activeTokens -= tokens;
      const end = this.now();
      const held = end - startedAt;
      lane.serviceMs = lane.serviceMs === undefined ? held : lane.serviceMs + EWMA * (held - lane.serviceMs);
      if (resident) {
        resident.active -= 1;
        resident.lastUsed = end;
      }
      this.pump();
    };
    const startedAt = now;
    const lease: Lease = {
      lane: lane.spec,
      step: candidate.step,
      stepIndex: candidate.index,
      slot,
      queued_ms: now - w.enqueuedAt,
      moved,
      loaded: p.loads,
      evicted: p.evict.map(r => ({ lane: r.lane, model: r.model, bytes: r.bytes })),
      release
    };
    if (!p.evict.length || !this.options.unload) {
      w.resolve(lease);
      return;
    }
    const unload = this.options.unload;
    p.evict
      .reduce<Promise<void>>((done, r) => done.then(() => unload(r)), Promise.resolve())
      .then(
        () => w.resolve(lease),
        (error: unknown) => {
          release();
          w.reject(error instanceof Error ? error : new Error(String(error)));
        }
      );
  }

  /** The host unloaded a model on its own (keep-alive ran out, a crash): its memory is free again. */
  unloaded(lane: string, model: string): void {
    const r = this.residents.get(`${lane}|${model}`);
    if (!r || r.active > 0) return;
    this.residents.delete(`${lane}|${model}`);
    this.pump();
  }

  private activeCount(): number {
    let n = 0;
    for (const lane of this.lanes.values()) n += lane.active;
    return n;
  }

  private checkDrained(): void {
    if (!this.draining || this.queue.length || this.activeCount() > 0) return;
    for (const resolve of this.drained.splice(0)) resolve();
  }
}

function defaultTimers(): TimersLike | undefined {
  const g = globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (h: unknown) => void };
  if (typeof g.setTimeout !== 'function' || typeof g.clearTimeout !== 'function') return undefined;
  const set = g.setTimeout;
  const clear = g.clearTimeout;
  return { setTimeout: (fn, ms) => set(fn, ms), clearTimeout: handle => clear(handle) };
}

export function createScheduler(options?: SchedulerOptions): Scheduler {
  return new Scheduler(options);
}
