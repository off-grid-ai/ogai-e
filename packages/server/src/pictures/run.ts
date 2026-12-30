// A picture from start to finish: the best chip that can make it, then the next, each move with its reason.
import os from 'node:os';
import type http from 'node:http';
import {
  engineRanOn,
  planPicture,
  schedulerErrorResponse,
  tooBigToDraw,
  type EngineRanOn,
  type EngineRequest,
  type Lease,
  type MediaProgress,
  type PicturePlan,
  type RouteStep,
  type Scheduler
} from '@ogai/router';
import type { CrashWatch } from '../crashes.js';
import { streamWork } from '../events.js';
import {
  ask,
  loadedBackend,
  ranHeaders,
  RECIPE_ENGINE,
  send,
  whyNotLoaded,
  type LemonadeHost
} from '../lemonade-run.js';
import { isBlank } from './blank.js';
import { draw, type Drawn, type NotDrawn } from './job.js';
import { canStay, engineFlags, filesBytes, memoryPlans, writeFlags, type ModelFiles } from './setup.js';

export const PICTURE_RECIPE = 'sd-cpp';
const ENGINE = RECIPE_ENGINE[PICTURE_RECIPE];

export interface PictureHost {
  lemonade: LemonadeHost;
  scheduler: Scheduler;
  crashes: CrashWatch;
}

export interface PictureModel {
  id: string;
  checkpoint?: string;
  checkpoints?: Record<string, string>;
  /** The settings saved with it. */
  recipe_options?: Record<string, unknown>;
}

export interface PictureRun {
  model: PictureModel;
  request: EngineRequest;
  /** The chips to try, best first. */
  steps: readonly RouteStep[];
  /** Whether one of them was asked for by name. */
  pinned: boolean;
  caller: string;
  /** Moves made before the first step. */
  before: EngineRanOn['fallback_from'];
  /** Aborted when the caller leaves. */
  left: AbortSignal;
  headers: Record<string, string>;
}

interface Resident {
  model_name: string;
  recipe?: string;
  backend_url?: string;
  pinned?: boolean;
  recipe_options?: Record<string, unknown>;
}

type Failed = Error & { status: number; body: unknown };

function failure(status: number, message: string, more: Record<string, unknown> = {}, type = 'server_error'): Failed {
  return Object.assign(new Error(message), { status, body: { error: { message, type, ...more } } });
}

/** Make the picture a request asks for, and answer it. With `stream`, what it is doing now comes first. */
export async function answerPicture(host: PictureHost, run: PictureRun, res: http.ServerResponse): Promise<void> {
  if (run.request.stream) {
    await streamWork(res, run.headers, tell => makePicture(host, run, progress => tell({ progress })));
    return;
  }
  try {
    const reply = await makePicture(host, run);
    send(res, 200, reply, { ...run.headers, ...ranHeaders(reply.ran_on) });
  } catch (error) {
    const { status, body, message } = error as Partial<Failed>;
    const busy = schedulerErrorResponse(error);
    if (run.left.aborted) return;
    if (busy) send(res, busy.status, busy.body, { ...run.headers, ...busy.headers });
    else if (body) send(res, status ?? 500, body, run.headers);
    else if (status) send(res, status, { error: { message, type: 'invalid_request_error' } }, run.headers);
    else throw error;
  }
}

async function makePicture(host: PictureHost, run: PictureRun, tell?: (progress: MediaProgress) => void) {
  const { model, request } = run;
  const files: ModelFiles = model.checkpoints ?? { main: model.checkpoint ?? model.id };
  const { input } = request;
  const read = planPicture(input, files.main ?? model.id, savedSettings(model));
  if (!read.ok) throw failure(400, read.error, {}, 'invalid_request_error');
  const plan = read.value;
  const tooBig = input.allow_low_memory === true ? undefined : tooBigToDraw(filesBytes(files), os.totalmem());
  if (tooBig) throw failure(422, tooBig, { code: 'not_enough_memory' }, 'invalid_request_error');
  // Said before anything is touched, so a wrong LoRA changes nothing.
  engineFlags(files, plan, false);

  const moves = [...run.before];
  let failed: NotDrawn | undefined;
  for (const step of await readyFirst(host, run)) {
    run.left.throwIfAborted();
    // One chip at a time: a picture waits for the best one instead of starting on the processor beside it.
    const lease = await host.scheduler.acquire({
      steps: [step],
      type: 'image',
      model: model.id,
      allowFallbacks: false,
      caller: run.caller,
      priority: 'default',
      signal: run.left
    });
    let made: Drawn | NotDrawn;
    let backend: string | undefined;
    try {
      made = await onChip(host, run, files, plan, step.device, input.save_memory === true, tell);
      if ('pictures' in made) backend = await loadedBackend(host.lemonade, model.id);
    } finally {
      lease.release();
    }
    if ('pictures' in made) return reply(run, plan, made, ranOn(host, step, backend, moves, lease));
    run.left.throwIfAborted();
    failed ??= made;
    if (made.refused) throw failure(400, made.failed, {}, 'invalid_request_error');
    moves.push({ runtime: ENGINE, device: step.device, reason: made.failed });
    tell?.({ phase: 'moving', from: step.device, reason: made.failed });
  }
  // The first chip's reason is the one that matters: it is where the picture was meant to be made.
  const why = failed ?? { failed: 'No chip here can make it.' };
  throw Object.assign(failure(502, why.failed, why.code ? { code: why.code } : {}), {
    body: { error: { message: why.failed, type: 'server_error', code: why.code }, fallback_from: moves }
  });
}

/** Steps, size and guidance kept with the model, by Lemonade's names. */
function savedSettings({ recipe_options: saved = {} }: PictureModel) {
  const number = (name: string): number | undefined =>
    typeof saved[name] === 'number' && saved[name] > 0 ? saved[name] : undefined;
  return { width: number('width'), height: number('height'), steps: number('steps'), guidance: number('cfg_scale') };
}

/** The chips to try. One that already holds the model comes first: it is there because the better ones could not. */
async function readyFirst(host: PictureHost, { steps, pinned, model }: PictureRun): Promise<RouteStep[]> {
  const chip = pinned ? undefined : chipOf(await resident(host, model.id));
  return [...steps].sort((a, b) => Number(b.device === chip) - Number(a.device === chip));
}

const flagsOf = (held: Resident | undefined): string => {
  const flags = held?.recipe_options?.sdcpp_args;
  return typeof flags === 'string' ? flags : '';
};
const chipOf = (held: Resident | undefined): unknown => held?.recipe_options?.[`${PICTURE_RECIPE}_backend`];

async function residents({ lemonade }: PictureHost): Promise<Resident[]> {
  const reply = await ask(lemonade, '/api/v1/health');
  const { all_models_loaded: all = [] } = (await reply.json()) as { all_models_loaded?: Resident[] };
  return all;
}

const resident = async (host: PictureHost, model: string): Promise<Resident | undefined> =>
  (await residents(host)).find(({ model_name }) => model_name === model);

/** Try one chip: with the whole model on it when there is room, then with its parts moved in and out. */
async function onChip(
  host: PictureHost,
  run: PictureRun,
  files: ModelFiles,
  plan: PicturePlan,
  device: string,
  saveMemory: boolean,
  tell?: (progress: MediaProgress) => void
): Promise<Drawn | NotDrawn> {
  const held = await resident(host, run.model.id);
  const here = chipOf(held) === device;
  const running = flagsOf(held);
  const keptWhole = here && running.includes('-t ') && !running.includes('--offload-to-cpu');
  let last: NotDrawn = { failed: `${run.model.id} did not load on ${device}.` };
  for (const saving of await memoryPlans(files, device, saveMemory, keptWhole)) {
    run.left.throwIfAborted();
    const made = await attempt(host, run, plan, device, engineFlags(files, plan, saving), tell);
    if ('pictures' in made) {
      if (!made.pictures.some(({ base64 }) => isBlank(Buffer.from(base64, 'base64')))) return made;
      return { failed: `The picture came out blank on ${device}.`, code: 'blank_picture' };
    }
    if (made.refused || run.left.aborted) return made;
    last = made;
  }
  return last;
}

async function attempt(
  host: PictureHost,
  { model, left }: PictureRun,
  plan: PicturePlan,
  device: string,
  flags: Map<string, string>,
  tell?: (progress: MediaProgress) => void
): Promise<Drawn | NotDrawn> {
  const { lemonade } = host;
  const post = (route: string, body: unknown): Promise<Response> =>
    ask(lemonade, route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  const written = lemonade.watchLog?.();
  let held = await resident(host, model.id);
  const wasPinned = held?.pinned === true;
  if (!held || chipOf(held) !== device || !canStay(flagsOf(held), flags)) {
    tell?.({ phase: 'loading', device });
    // One picture model at a time: two would crowd each other off the card. One that is drawing, or that its owner
    // asked to keep, stays.
    for (const other of await residents(host))
      if (other.recipe === PICTURE_RECIPE && other.model_name !== model.id && !other.pinned)
        await post('/api/v1/unload', { model_name: other.model_name });
    const loaded = await host.crashes.whileMoving([model.id], () =>
      post('/api/v1/load', {
        model_name: model.id,
        [`${PICTURE_RECIPE}_backend`]: device,
        sdcpp_args: writeFlags(flags)
      })
    );
    if (!loaded.ok) return notLoaded((await loaded.json().catch(() => ({}))) as RefusedLoad, written);
    held = await resident(host, model.id);
  }
  if (!held?.backend_url) return { failed: `${model.id} stopped right after it loaded.` };
  const keep = (pinned: boolean): Promise<unknown> => post('/internal/pin', { model_name: model.id, pinned });
  // Lemonade does not see this work, so another model could take the memory in the middle of it.
  await keep(true);
  try {
    return await draw({ ...lemonade, url: new URL(held.backend_url).origin }, plan, tell, left);
  } catch (error) {
    if (left.aborted) throw error;
    const cause = whyNotLoaded({ error: { code: 'model_load_error' } }, written);
    return {
      failed: cause?.reason ?? 'The picture engine stopped in the middle of the picture.',
      ...(cause?.code === 'out_of_memory' ? { code: cause.code } : {})
    };
  } finally {
    await keep(wasPinned).catch(() => undefined);
  }
}

interface RefusedLoad {
  error?: { message?: string } | string;
}

function notLoaded(body: RefusedLoad, written: (() => string) | undefined): NotDrawn {
  const cause = whyNotLoaded(body, written);
  const said = typeof body.error === 'string' ? body.error : body.error?.message;
  return {
    failed: cause?.reason ?? said ?? 'The picture engine did not start.',
    ...(cause?.code === 'out_of_memory' ? { code: cause.code } : {})
  };
}

function ranOn(
  { lemonade }: PictureHost,
  step: RouteStep,
  backend: string | undefined,
  moves: EngineRanOn['fallback_from'],
  { queued_ms, slot }: Lease
): EngineRanOn {
  const planned = { runtime: ENGINE, device: step.device };
  const ran = engineRanOn(planned, backend, undefined, ENGINE, undefined, lemonade.build);
  return { ...ran, fallback_from: [...moves, ...ran.fallback_from], queued_ms, slot };
}

function reply({ model }: PictureRun, plan: PicturePlan, { pictures }: Drawn, ran_on: EngineRanOn) {
  const { width, height, steps, guidance } = plan;
  return {
    created: Math.floor(Date.now() / 1000),
    model: model.id,
    size: `${width}x${height}`,
    // What the model's own settings filled in, for a caller that shows them.
    steps,
    guidance,
    data: pictures.map(({ base64, seed }) => ({ b64_json: base64, mime_type: 'image/png', seed })),
    ran_on
  };
}
