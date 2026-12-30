// A picture or a clip from start to finish: the best chip that can make it, then the next, each move with its reason.
import type http from 'node:http';
import {
  engineRanOn,
  schedulerErrorResponse,
  type EngineRanOn,
  type EngineRequest,
  type Lease,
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
import type { EngineFolder } from '../lemonade.js';
import { cardName } from './card.js';
import { CLIP } from './clip.js';
import { draw, noComputerMemory, type NotDrawn } from './job.js';
import type { MediaKind, Reply, Saved, Tell } from './kind.js';
import { PICTURE } from './picture.js';
import { canStay, writeFlags, type ModelFiles } from './setup.js';

export const PICTURE_RECIPE = 'sd-cpp';
/** The system ends a program this way (signal 9) when the computer has no memory left. */
const KILLED = /had exited with code 137\b/;
/** An engine that dies lets go of the graphics card last, which took 300 ms with a 6 GB model. */
const ENDS_WITHIN_MS = 1_500;
const ENGINE = RECIPE_ENGINE[PICTURE_RECIPE];

export interface PictureHost {
  lemonade: LemonadeHost;
  scheduler: Scheduler;
  crashes: CrashWatch;
  /** Where its engines are, to say which card one runs on. */
  engines?: EngineFolder;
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
  /** This server's address, as the caller knows it. */
  origin: string;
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

/** Make the picture or clip a request asks for, and answer it. With `stream`, what it is doing now comes first. */
export async function answerPicture(host: PictureHost, run: PictureRun, res: http.ServerResponse): Promise<void> {
  const make = (tell?: Tell): Promise<Reply> =>
    run.request.type === 'video' ? makeOne(host, run, CLIP, tell) : makeOne(host, run, PICTURE, tell);
  if (run.request.stream) {
    await streamWork(res, run.headers, tell => make(progress => tell({ progress })));
    return;
  }
  try {
    const reply = await make();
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

type Planned = { seed?: number; loras?: readonly unknown[] };

async function makeOne<Plan extends Planned, Made>(
  host: PictureHost,
  run: PictureRun,
  kind: MediaKind<Plan, Made>,
  tell?: Tell
): Promise<Reply> {
  const { model, request } = run;
  const files: ModelFiles = { ...model.checkpoints, main: model.checkpoints?.main ?? model.checkpoint ?? model.id };
  const { input } = request;
  const read = kind.plan(input, files, savedSettings(model));
  if (!read.ok) throw failure(400, read.error, {}, 'invalid_request_error');
  const plan = read.value;
  const tooBig = input.allow_low_memory === true ? undefined : kind.tooBig?.(files);
  if (tooBig) throw failure(422, tooBig, { code: 'not_enough_memory' }, 'invalid_request_error');
  // Said before anything is touched, so a wrong file changes nothing.
  kind.flags(files, plan, false, run.steps[0]?.device ?? '');

  const moves = [...run.before];
  let failed: NotDrawn | undefined;
  for (const step of await readyFirst(host, run)) {
    run.left.throwIfAborted();
    // One chip at a time: a picture waits for the best one instead of starting on the processor beside it.
    const lease = await host.scheduler.acquire({
      steps: [step],
      type: kind.type,
      model: model.id,
      allowFallbacks: false,
      caller: run.caller,
      priority: 'default',
      signal: run.left
    });
    let done: { made: Made } | NotDrawn;
    let backend: string | undefined;
    try {
      done = await onChip(host, run, kind, files, plan, step.device, input.save_memory === true, tell);
      if ('made' in done) backend = await loadedBackend(host.lemonade, model.id);
    } finally {
      lease.release();
    }
    if ('made' in done)
      return kind.reply(model.id, plan, done.made, await ranOn(host, step, backend, moves, lease), run.origin);
    run.left.throwIfAborted();
    failed ??= done;
    if (done.refused) throw failure(400, done.failed, {}, 'invalid_request_error');
    moves.push({ runtime: ENGINE, device: step.device, reason: done.failed });
    if (done.final) {
      failed = done;
      break;
    }
    tell?.({ phase: 'moving', from: step.device, reason: done.failed });
  }
  // The first chip's reason is the one that matters: it is where the work was meant to be made.
  const why = failed ?? { failed: 'No chip here can make it.' };
  throw Object.assign(failure(502, why.failed, why.code ? { code: why.code } : {}), {
    body: { error: { message: why.failed, type: 'server_error', code: why.code }, fallback_from: moves }
  });
}

/** Steps, size and guidance kept with the model, by Lemonade's names. */
const savedSettings =
  ({ recipe_options: saved = {} }: PictureModel): Saved =>
  name =>
    typeof saved[name] === 'number' && saved[name] > 0 ? saved[name] : undefined;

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
async function onChip<Plan extends Planned, Made>(
  host: PictureHost,
  run: PictureRun,
  kind: MediaKind<Plan, Made>,
  files: ModelFiles,
  plan: Plan,
  device: string,
  saveMemory: boolean,
  tell?: Tell
): Promise<{ made: Made } | NotDrawn> {
  const held = await resident(host, run.model.id);
  const here = chipOf(held) === device;
  const running = flagsOf(held);
  const keptWhole = here && running.includes('-t ') && !/--offload-to-cpu|--params-backend/.test(running);
  let last: NotDrawn = { failed: `${run.model.id} did not load on ${device}.` };
  for (const saving of await kind.savings(files, plan, device, saveMemory, keptWhole)) {
    run.left.throwIfAborted();
    const done = await attempt(host, run, kind, plan, device, kind.flags(files, plan, saving, device), tell);
    if ('made' in done) {
      if (!kind.blank(done.made)) return done;
      return { failed: `The ${kind.noun} came out blank on ${device}.`, code: 'blank_picture' };
    }
    if (done.refused || done.final || run.left.aborted) return done;
    last = done;
  }
  return last;
}

async function attempt<Plan extends Planned, Made>(
  host: PictureHost,
  { model, left }: PictureRun,
  kind: MediaKind<Plan, Made>,
  plan: Plan,
  device: string,
  flags: Map<string, string>,
  tell?: Tell
): Promise<{ made: Made } | NotDrawn> {
  const { lemonade } = host;
  const post = (route: string, body: unknown): Promise<Response> =>
    ask(lemonade, route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  const written = lemonade.watchLog?.();
  // A Mac has one build for both its chips, which takes the graphics chip unless told otherwise.
  if (device === 'cpu') flags.set('--backend', 'cpu');
  let held = await resident(host, model.id);
  const wasPinned = held?.pinned === true;
  if (!held || chipOf(held) !== device || !canStay(flagsOf(held), flags)) {
    const card = tell && host.engines ? await cardName(host.engines, device) : undefined;
    tell?.({ phase: 'loading', device, ...(card ? { backend_reported: card } : {}) });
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
    return await draw({ ...lemonade, url: new URL(held.backend_url).origin }, kind, plan, tell, left);
  } catch (error) {
    if (left.aborted) throw error;
    // Freeing what is left of it makes Lemonade write down how it ended, once it has: its line drops a little earlier.
    await new Promise(resolve => setTimeout(resolve, ENDS_WITHIN_MS));
    await post('/api/v1/unload', { model_name: model.id }).catch(() => undefined);
    if (KILLED.test(written?.() ?? '')) return noComputerMemory(kind.noun);
    const cause = whyNotLoaded({ error: { code: 'model_load_error' } }, written);
    return {
      failed: cause?.reason ?? `The engine stopped in the middle of the ${kind.noun}.`,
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

async function ranOn(
  { lemonade, engines }: PictureHost,
  step: RouteStep,
  backend: string | undefined,
  moves: EngineRanOn['fallback_from'],
  { queued_ms, slot }: Lease
): Promise<EngineRanOn> {
  const planned = { runtime: ENGINE, device: step.device };
  const ran = engineRanOn(planned, backend, undefined, ENGINE, undefined, lemonade.build);
  const card = engines ? await cardName(engines, ran.device) : undefined;
  return {
    ...ran,
    ...(card ? { backend_reported: card } : {}),
    fallback_from: [...moves, ...ran.fallback_from],
    queued_ms,
    slot
  };
}
