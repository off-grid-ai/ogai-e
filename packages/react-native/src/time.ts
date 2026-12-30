import type { EngineDevice, RoutePlan } from '@ogai/router';

export const TIMED_OUT = 'It did not load in';

/** Fails when a load takes longer than its limit. A native load can't be interrupted: `late` cleans up after it. */
export async function inTime<T>(loading: Promise<T>, limitMs: number, late: (loaded: T) => unknown): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gaveUp = false;
  loading.then(loaded => (gaveUp ? late(loaded) : undefined)).catch(() => {});
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      gaveUp = true;
      reject(new Error(`${TIMED_OUT} ${limitMs / 1000} seconds.`));
    }, limitMs);
  });
  return Promise.race([loading, timeout]).finally(() => clearTimeout(timer));
}

/** A model that landed on the CPU stays there when the CPU is the next chip anyway. */
export function staysOnCpu({ plan }: { plan: RoutePlan }, index: number, landed: EngineDevice): boolean {
  return landed === 'cpu' && plan.allowFallbacks && plan.steps[index + 1]?.device === 'cpu';
}
