// One picture on a running engine: hand it over, follow it, stop it, and read what came back.
import path from 'node:path';
import type { MediaProgress, PicturePlan } from '@ogai/router';
import { ask, type LemonadeHost } from '../lemonade-run.js';

const LOOK_EVERY_MS = 150;
/** A stopped job ends at its next step; past this it is left behind. */
const STOP_WITHIN_MS = 30_000;

export interface Drawn {
  pictures: { base64: string; seed: number }[];
}

/** Why the engine made no picture. `refused` is the request's own fault, so no other chip would do better. */
export interface NotDrawn {
  failed: string;
  code?: 'out_of_memory' | 'blank_picture';
  refused?: boolean;
}

interface Job {
  status: string;
  progress?: { stage?: string; completed?: number | null; total?: number | null; pass?: number };
  preview?: { step: number; total_steps: number; b64_json: string } | null;
  result?: { images?: { b64_json?: string }[] } | null;
  error?: { code?: string; message?: string } | string | null;
}

/** A step that comes out empty is, in practice, an allocation that failed because the card is full. */
const NO_ROOM =
  /prompt encoding failed|diffusion output shape|out of (?:device )?memory|OutOfDeviceMemory|failed to allocate/i;

/** The engine's request for a plan. Its steps and guidance go inside `sample_params`: outside, it ignores them. */
export function engineRequest(plan: PicturePlan, seed: number, previews: boolean): Record<string, unknown> {
  return {
    prompt: plan.prompt,
    negative_prompt: plan.negativePrompt,
    width: plan.width,
    height: plan.height,
    seed,
    batch_count: plan.count,
    sample_params: {
      sample_steps: plan.steps,
      sample_method: plan.sampler,
      ...(plan.scheduler ? { scheduler: plan.scheduler } : {}),
      guidance: { txt_cfg: plan.guidance }
    },
    ...(plan.references.length ? { ref_images: plan.references } : {}),
    ...(plan.start ? { init_image: plan.start.image, strength: plan.start.strength } : {}),
    ...(plan.loras.length
      ? { lora: plan.loras.map(lora => ({ path: path.basename(lora.path), multiplier: lora.weight })) }
      : {}),
    // Left out when it isn't needed: a chip may tile on its own account.
    ...(plan.tiled ? { vae_tiling_params: { enabled: true } } : {}),
    // A rough look after every step, which needs no other model.
    ...(previews ? { preview: 'proj', preview_interval: 1 } : {}),
    output_format: 'png'
  };
}

/** What a job is doing, in the words every host uses. Undefined for the moments with nothing to say. */
export function progressOf({ progress, preview }: Job): MediaProgress | undefined {
  const frame = preview ? { preview: `data:image/png;base64,${preview.b64_json}` } : {};
  switch (progress?.stage ?? '') {
    case 'loading':
    case 'conditioning':
    case 'vae_encode':
      // The parts load one after another, some of them between two steps.
      return preview ? undefined : { phase: 'reading' };
    case 'sampling':
      return { phase: 'drawing', step: progress?.completed ?? 0, total: progress?.total ?? undefined, ...frame };
    case 'vae_decode':
    case 'tiling':
      return { phase: 'decoding', ...frame };
    default:
      return undefined;
  }
}

export async function draw(
  engine: LemonadeHost,
  plan: PicturePlan,
  onProgress: ((progress: MediaProgress) => void) | undefined,
  signal: AbortSignal
): Promise<Drawn | NotDrawn> {
  const seed = plan.seed ?? Math.floor(Math.random() * 2 ** 31);
  // The engine lists the LoRAs in its folder when it is asked what it can do, and takes only the ones it listed.
  if (plan.loras.length) await ask(engine, '/sdcpp/v1/capabilities');
  const sent = await ask(engine, '/sdcpp/v1/img_gen', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(engineRequest(plan, seed, onProgress !== undefined))
  });
  if (!sent.ok) return { failed: await said(sent), refused: sent.status === 400 };
  const { id } = (await sent.json()) as { id: string };
  const stop = (): void => {
    ask(engine, `/sdcpp/v1/jobs/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
  };
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await follow(engine, id, seed, onProgress, signal);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

async function follow(
  engine: LemonadeHost,
  id: string,
  seed: number,
  onProgress: ((progress: MediaProgress) => void) | undefined,
  signal: AbortSignal
): Promise<Drawn | NotDrawn> {
  let told = '';
  let stopBy = Infinity;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, LOOK_EVERY_MS));
    const reply = await ask(engine, `/sdcpp/v1/jobs/${id}`);
    if (!reply.ok) return { failed: await said(reply) };
    const job = (await reply.json()) as Job;
    if (job.status === 'completed') {
      const pictures = (job.result?.images ?? []).flatMap(({ b64_json }, i) =>
        b64_json ? [{ base64: b64_json, seed: seed + i }] : []
      );
      return pictures.length ? { pictures } : { failed: 'The engine finished without a picture.' };
    }
    if (job.status === 'failed' || job.status === 'cancelled') return whyNot(job);
    // The job is followed to its end, so the chip is free when the next one in line gets it.
    if (signal.aborted) {
      stopBy = Math.min(stopBy, Date.now() + STOP_WITHIN_MS);
      if (Date.now() > stopBy) return { failed: 'Stopped.' };
      continue;
    }
    const progress = onProgress && progressOf(job);
    const now = JSON.stringify(progress);
    if (progress && now !== told) onProgress(progress);
    told = now ?? told;
  }
}

function whyNot({ status, error }: Job): NotDrawn {
  const words = (typeof error === 'string' ? error : error?.message) ?? '';
  // It names the line of its own script that failed first.
  const message = words.replace(/^line \d+, column \d+:\s*/i, '').trim();
  if (NO_ROOM.test(message))
    return {
      failed: 'The graphics card ran out of memory. Free other models and try again.',
      code: 'out_of_memory'
    };
  return { failed: message || `The picture ${status}.` };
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
