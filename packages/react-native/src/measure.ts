import { getBackendDevicesInfo } from '@ogai/llama.rn';
import { processorShare, type DeviceSteps } from '@ogai/router';

// The engine counts its steps for the whole app, so two jobs at once would look like one.
let running = 0;
let started = 0;

async function steps(): Promise<DeviceSteps[]> {
  return getBackendDevicesInfo().catch(() => []);
}

export interface Timed<T> {
  value: T;
  ms: number;
  processorShare?: number;
}

/** Time a job, and read how much of it the processor did. Two jobs at once give no share rather than a wrong one. */
export async function measured<T>(onChip: boolean, job: () => Promise<T>): Promise<Timed<T>> {
  const alone = running === 0;
  running += 1;
  started += 1;
  const mine = started;
  try {
    const before = onChip ? await steps() : [];
    const from = Date.now();
    const value = await job();
    const ms = Date.now() - from;
    const share = onChip ? processorShare(before, await steps()) : undefined;
    return { value, ms, ...(share !== undefined && alone && started === mine ? { processorShare: share } : {}) };
  } finally {
    running -= 1;
  }
}
