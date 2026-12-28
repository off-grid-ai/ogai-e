// runRoute with a scheduler in front: each step waits for a slot on its lane, a busy first choice moves the request
// to the next device in the open, and the reply says how long it queued and which slot ran it.
import type { EngineRunMeta } from '../engine/contract';
import type { EngineRanOn } from '../engine/hosts';
import { EngineRouteError, EngineStepError, type RoutePlan, type RouteStep } from '../engine/route';
import { SchedulerBusyError, type AcquireRequest, type Lease, type Scheduler } from './scheduler';

/** What ran, with the queue's part: time waiting, the slot, the lane, and any model loaded or unloaded for it. */
export interface ScheduledRunMeta extends EngineRunMeta {
  queued_ms: number;
  slot: number;
  lane: string;
  node?: string;
  loaded?: boolean;
  evicted?: { lane: string; model: string; bytes: number }[];
}

export interface StepContext {
  lane: Lease['lane'];
  slot: number;
}

export type ScheduleOptions = Omit<AcquireRequest, 'steps' | 'allowFallbacks'>;

/**
 * Run a plan through the scheduler. A step that fails before any output frees its slot and the request waits for
 * the next step's lane, like runRoute; output already sent, or an error that is not an EngineStepError, is thrown
 * as is. Busy moves and failures both land in fallback_from, in the order they happened.
 */
export async function scheduleRoute<T>(
  scheduler: Scheduler,
  plan: RoutePlan,
  exec: (step: RouteStep, ctx: StepContext) => Promise<T>,
  options: ScheduleOptions = {}
): Promise<{ value: T; meta: ScheduledRunMeta }> {
  const failed: EngineRunMeta['fallback_from'] = [];
  let steps = plan.steps;
  let queued = 0;
  while (steps.length) {
    const lease = await scheduler.acquire({ ...options, steps, allowFallbacks: plan.allowFallbacks });
    queued += lease.queued_ms;
    const { step } = lease;
    try {
      const value = await exec(step, { lane: lease.lane, slot: lease.slot });
      const moved = lease.moved.map(m => ({ engine: m.runtime, device: m.device, reason: m.reason }));
      return {
        value,
        meta: {
          engine: step.runtime,
          device: step.device,
          format: step.format,
          fallback_from: [...failed, ...moved],
          queued_ms: queued,
          slot: lease.slot,
          lane: lease.lane.id,
          ...(lease.lane.node ? { node: lease.lane.node } : {}),
          ...(lease.loaded ? { loaded: true } : {}),
          ...(lease.evicted.length ? { evicted: lease.evicted } : {})
        }
      };
    } catch (error) {
      if (!(error instanceof EngineStepError) || error.outputStarted) throw error;
      failed.push({ engine: step.runtime, device: step.device, reason: error.message });
      if (!plan.allowFallbacks) break;
      steps = steps.filter((_, i) => i !== lease.stepIndex);
    } finally {
      lease.release();
    }
  }
  throw new EngineRouteError(
    plan.steps.length ? `every candidate failed (${failed.length} tried)` : 'no runtime can run this request here',
    failed,
    plan.rejected
  );
}

/** A host's ran_on with the queue's part added: queued_ms, slot, and the busy moves first in fallback_from. */
export function ranOnWithLease(
  ranOn: EngineRanOn,
  lease: Pick<Lease, 'queued_ms' | 'slot' | 'moved'>
): EngineRanOn & { queued_ms: number; slot: number } {
  return {
    ...ranOn,
    queued_ms: lease.queued_ms,
    slot: lease.slot,
    fallback_from: [...lease.moved, ...ranOn.fallback_from]
  };
}

/** The response headers for the queue's part, beside the ones gatewayRanHeaders writes. */
export function leaseHeaders(lease: Pick<Lease, 'queued_ms' | 'slot' | 'lane'>): Record<string, string> {
  return {
    'x-ogai-queued-ms': String(lease.queued_ms),
    'x-ogai-slot': String(lease.slot),
    'x-ogai-lane': lease.lane.id
  };
}

/** The HTTP answer for a refused or cancelled request: 429 or 503 with Retry-After, never a hang or a silent drop. */
export function schedulerErrorResponse(error: unknown):
  | {
      status: number;
      headers: Record<string, string>;
      body: { error: { message: string; type: string; code: string } };
    }
  | undefined {
  if (error instanceof SchedulerBusyError) {
    const busy = error;
    return {
      status: busy.status,
      headers: busy.retryAfterSeconds > 0 ? { 'retry-after': String(busy.retryAfterSeconds) } : {},
      body: {
        error: {
          message: busy.message,
          type: busy.status === 429 ? 'rate_limit_exceeded' : 'server_busy',
          code: busy.code
        }
      }
    };
  }
  return undefined;
}
