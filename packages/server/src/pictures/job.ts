// One job on a running engine: hand it over, follow it, stop it, and read what came back.
import type { LoadFailureCode, MediaProgress } from '@ogai/router';
import { ask, type LemonadeHost } from '../lemonade-run.js';
import type { Job, MediaKind, Tell } from './kind.js';

const LOOK_EVERY_MS = 150;
/** A stopped job ends at its next step; past this it is left behind. */
const STOP_WITHIN_MS = 30_000;

/** Why the engine made nothing. `refused` is the request's own fault, so no other chip would do better. `final` is a
 *  failure every chip would meet: the computer's own memory ran out, or the finished clip could not be written. */
export interface NotDrawn {
  failed: string;
  code?: LoadFailureCode | 'blank_picture';
  refused?: boolean;
  final?: boolean;
}

/** A step that comes out empty is, in practice, an allocation that failed because the card is full. */
const NO_ROOM =
  /prompt encoding failed|diffusion output shape|out of (?:device )?memory|OutOfDeviceMemory|failed to allocate/i;

/** What a job is doing, in the words every host uses. Undefined for the moments with nothing to say. */
export function progressOf(
  { progress, preview }: Job,
  step: (progress: NonNullable<Job['progress']>) => { step: number; total?: number }
): MediaProgress | undefined {
  const frame = preview ? { preview: `data:image/png;base64,${preview.b64_json}` } : {};
  switch (progress?.stage ?? '') {
    case 'loading':
    case 'conditioning':
    case 'vae_encode':
      // The parts load one after another, some of them between two steps.
      return preview ? undefined : { phase: 'reading' };
    case 'sampling':
      return { phase: 'drawing', ...step(progress ?? {}), ...frame };
    case 'vae_decode':
    case 'tiling':
    case 'encoding':
      return { phase: 'decoding', ...frame };
    default:
      return undefined;
  }
}

/** The computer's own memory ran out. Every chip loads the model through it, so no other one would do better. */
export const noComputerMemory = (noun: string): NotDrawn => ({
  failed: `This computer ran out of memory making the ${noun}. Close other apps or pick a smaller model.`,
  code: 'out_of_memory',
  final: true
});
/** How the engine says so. */
const NO_COMPUTER_MEMORY = /RAM graph capacity exceeded|cannot allocate|insufficient memory|bad_alloc/i;
/** It was made, and could not be written down. */
const NOT_WRITTEN = /failed to encode/i;

export async function draw<Plan extends { seed?: number; loras?: readonly unknown[] }, Made>(
  engine: LemonadeHost,
  kind: MediaKind<Plan, Made>,
  plan: Plan,
  onProgress: Tell | undefined,
  signal: AbortSignal
): Promise<{ made: Made } | NotDrawn> {
  const seed = plan.seed ?? Math.floor(Math.random() * 2 ** 31);
  // The engine lists the LoRAs in its folder when it is asked what it can do, and takes only the ones it listed.
  if (plan.loras?.length) await ask(engine, '/sdcpp/v1/capabilities');
  const sent = await ask(engine, kind.route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(kind.body(plan, seed, onProgress !== undefined))
  });
  if (!sent.ok) return { failed: await said(sent), refused: sent.status === 400 };
  const { id } = (await sent.json()) as { id: string };
  const stop = (): void => {
    ask(engine, `/sdcpp/v1/jobs/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
  };
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await follow(engine, kind, plan, id, seed, onProgress, signal);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

async function follow<Plan extends { seed?: number }, Made>(
  engine: LemonadeHost,
  kind: MediaKind<Plan, Made>,
  plan: Plan,
  id: string,
  seed: number,
  onProgress: Tell | undefined,
  signal: AbortSignal
): Promise<{ made: Made } | NotDrawn> {
  let told = '';
  let stopBy = Infinity;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, LOOK_EVERY_MS));
    const reply = await ask(engine, `/sdcpp/v1/jobs/${id}`);
    if (!reply.ok) return { failed: await said(reply) };
    const job = (await reply.json()) as Job;
    if (job.status === 'completed') {
      const made = kind.made(job, seed);
      return made ? { made } : { failed: `The engine finished without a ${kind.noun}.` };
    }
    if (job.status === 'failed' || job.status === 'cancelled') return whyNot(job, kind.noun);
    // The job is followed to its end, so the chip is free when the next one in line gets it.
    if (signal.aborted) {
      stopBy = Math.min(stopBy, Date.now() + STOP_WITHIN_MS);
      if (Date.now() > stopBy) return { failed: 'Stopped.' };
      continue;
    }
    const progress = onProgress && progressOf(job, at => kind.step(plan, at));
    const now = JSON.stringify(progress);
    if (progress && now !== told) onProgress(progress);
    told = now ?? told;
  }
}

function whyNot({ status, error }: Job, noun: string): NotDrawn {
  const words = (typeof error === 'string' ? error : error?.message) ?? '';
  // It names the line of its own script that failed first.
  const message = words.replace(/^line \d+, column \d+:\s*/i, '').trim();
  if (NO_COMPUTER_MEMORY.test(message)) return noComputerMemory(noun);
  if (NO_ROOM.test(message))
    return {
      failed: 'The graphics card ran out of memory. Free other models and try again.',
      code: 'out_of_memory'
    };
  return { failed: message || `The ${noun} ${status}.`, final: NOT_WRITTEN.test(message) };
}

async function said(reply: Response): Promise<string> {
  const text = await reply.text();
  try {
    const { error, message } = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    return (typeof error === 'string' ? error : error?.message) ?? message ?? text;
  } catch {
    return text || `The picture engine answered ${reply.status}.`;
  }
}
