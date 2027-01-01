/// <reference types="node" />
// @ogai/router/lemonade: run one planned step on a Lemonade host and answer it the OGAI-E way. Node only. The
// ogai-e server and the desktop app both answer /v1/run through this, so there is one implementation to keep.
import type http from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import type { EngineType } from '../engine/contract';
import {
  engineRanOn,
  lemonadeDevice,
  reportedDevice,
  type EngineRanOn,
  type LemonadeSystemInfo
} from '../engine/hosts';
import { hostedEngine, type RouteStep } from '../engine/route';
import { loadFailure, type LoadFailure } from '../load-failure';
import { offeredTools, withWrittenCalls, WrittenCallFrames, type Offered } from '../tool-requests';

/** A Lemonade host: where to reach it, and what the caller knows about it. */
export interface LemonadeHost {
  url: string;
  /** Its LEMONADE_API_KEY, when it is locked. */
  key?: string;
  /** The engine build it runs, for `ran_on.build`. */
  build?: string;
  /** The models the caller started it with, each with its main file. Its system info is then fixed and kept. */
  ours?: Readonly<Record<string, string>>;
  /** The Lemonade recipe of each model the caller knows. */
  recipes?: Readonly<Record<string, string>>;
  /** Marks the engines' log now; the function it returns reads what they wrote since. Gives a failed load its reason. */
  watchLog?: () => () => string;
  /** More fetch options for every call, such as a dispatcher with no timeouts. */
  init?: RequestInit;
  /** Sends every call in place of the built-in fetch, such as one that waits as long as the work takes. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** Why the step did not do the work; nothing has been answered yet, so the next step can. */
export interface NotDone {
  status: number;
  message: string;
  type: string;
  /** Why the model did not load, when the engine's log says. */
  code?: LoadFailure['code'];
}

/** A request body ready to send: JSON, or the multipart form a transcription needs. */
export interface LemonadeBody {
  body: string | Uint8Array;
  contentType: string;
  /** Lemonade's route, when it is not the type's own. */
  route?: string;
  /** What the caller itself changed, added to a successful JSON reply. */
  notes?: Record<string, unknown>;
  /** Makes the caller's answer of a successful JSON reply. */
  read?: (answer: Record<string, unknown>) => LemonadeRead | Promise<LemonadeRead>;
}

/** The caller's answer, the request for the next part of long work, or the step handed back as an engine's refusal is. */
export type LemonadeRead = { answer: Record<string, unknown> } | { next: LemonadeBody } | { refused: NotDone };

/** The caller's record of one request (the desktop's request log). Every method is optional. */
export interface LemonadeRunLog {
  finish?(result: unknown, error?: unknown, cancelled?: boolean): void;
  update?(patch: { backend: string; metrics?: Record<string, unknown> }): void;
}

export interface LemonadeRun {
  /** The model's recipe, when the host's `recipes` does not have it. Names the engine in `ran_on`. */
  recipe?: string;
  /** Another step can take over: a failure is handed back, not answered. */
  canMove?: boolean;
  /** A pinned request: true when the engine ran it somewhere the pin does not allow. Refused with a 409. */
  pinMissed?: (ran: EngineRanOn) => boolean;
  /** Moves made before this step, listed first in `ran_on.fallback_from`. */
  before?: EngineRanOn['fallback_from'];
  /** The scheduler's slot for this step: how long it queued, which slot and lane ran it. */
  queue?: { queued_ms: number; slot: number; lane: string };
  /** Where a finished clip's `url` points. Default: through this server when Lemonade is locked, else Lemonade. */
  videoLink?: (id: string) => string;
  log?: LemonadeRunLog;
  /** Sees a streamed reply's bytes as they pass, with its headers (the desktop's request log reads them). */
  observe?: (
    stream: Readable & { headers: Record<string, string>; statusCode: number },
    res: http.ServerResponse
  ) => void;
}

/** Lemonade's OpenAI-style route for each type. */
export const LEMONADE_ROUTES: Record<EngineType, string> = {
  chat: '/api/v1/chat/completions',
  embed: '/api/v1/embeddings',
  rerank: '/api/v1/rerank',
  // A text model picks a label by writing one letter.
  label: '/api/v1/completions',
  // ort-server's own route: the engine service has none for pages.
  ocr: '/read',
  image: '/api/v1/images/generations',
  stt: '/api/v1/audio/transcriptions',
  tts: '/api/v1/audio/speech',
  video: '/api/v1/videos'
};

/** The engine behind each Lemonade recipe, named in `ran_on` (Lemonade is the host, not the engine). */
export const RECIPE_ENGINE: Readonly<Record<string, string>> = {
  llamacpp: 'llama.cpp',
  'sd-cpp': 'sd.cpp',
  whispercpp: 'whisper.cpp',
  kokoro: 'kokoro',
  onnxruntime: 'onnxruntime',
  executorch: 'executorch',
  mlx: 'mlx',
  anemll: 'anemll',
  litert: 'litert-lm'
};

const VIDEO_POLL_MS = 1_000;

/** A pooled connection Lemonade had already closed: the request never reached it, so sending it again is safe. */
export function staleConnection(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  return code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE';
}

/** Ask Lemonade. A connection it closed in the meantime is retried once on a new one, before any reply has come. */
export async function askLemonade(host: LemonadeHost, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (host.key) headers.set('authorization', `Bearer ${host.key}`);
  // The engine service is on this computer: a redirect would lead a request off it.
  const sent = { redirect: 'manual' as const, ...host.init, ...init, headers };
  try {
    return await (host.fetch ?? fetch)(`${host.url}${path}`, sent);
  } catch (error) {
    if (!staleConnection(error) || init.signal?.aborted) throw error;
    return (host.fetch ?? fetch)(`${host.url}${path}`, sent);
  }
}

export function send(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** Lemonade answers a video with a job: wait for it, then return the finished job with a link to the clip. */
async function finishedVideo(
  host: LemonadeHost,
  submitted: Response,
  link: (id: string) => string,
  signal: AbortSignal
): Promise<Response> {
  if (!submitted.ok) return submitted;
  const { id } = (await submitted.json()) as { id: string };
  for (;;) {
    const res = await askLemonade(host, `${LEMONADE_ROUTES.video}/${id}`, { signal });
    if (!res.ok) return res;
    const job = (await res.json()) as { status?: string };
    if (job.status !== 'queued' && job.status !== 'running' && job.status !== 'in_progress') {
      const done = job.status === 'completed';
      return Response.json(
        { object: 'video', ...job, ...(done ? { url: link(id) } : {}) },
        { status: done ? 200 : 500 }
      );
    }
    await new Promise(resolve => setTimeout(resolve, VIDEO_POLL_MS));
  }
}

/** A finished clip's bytes. A client never holds a locked Lemonade's key, so the server fetches it. */
export async function sendLemonadeVideo(host: LemonadeHost, id: string, res: http.ServerResponse): Promise<void> {
  const clip = await askLemonade(host, `${LEMONADE_ROUTES.video}/${encodeURIComponent(id)}/content`).catch(
    () => undefined
  );
  if (!clip?.ok || !clip.body) {
    const message = clip ? `No finished video ${id}.` : 'Lemonade did not answer.';
    send(res, clip ? 404 : 502, { error: { message, type: 'invalid_request_error' } });
    return;
  }
  res.writeHead(200, { 'Content-Type': clip.headers.get('content-type') ?? 'video/webm' });
  await pipeline(Readable.fromWeb(clip.body), res).catch(() => undefined);
}

/** What a host the caller started runs is fixed from its start, so each start is asked once. */
const ownInfo = new WeakMap<LemonadeHost, LemonadeSystemInfo>();

/** Lemonade's own probe of what it can run here, with its config: a recipe pinned to one backend runs only there. */
export async function lemonadeInfo(host: LemonadeHost): Promise<LemonadeSystemInfo | undefined> {
  const known = ownInfo.get(host);
  if (known) return known;
  const info = await probeInfo(host);
  if (info && host.ours) ownInfo.set(host, info);
  return info;
}

async function probeInfo(host: LemonadeHost): Promise<LemonadeSystemInfo | undefined> {
  try {
    const res = await askLemonade(host, '/api/v1/system-info');
    if (!res.ok) return undefined;
    const info = (await res.json()) as LemonadeSystemInfo;
    const config = await askLemonade(host, '/internal/config').then(
      r => (r.ok ? (r.json() as Promise<Record<string, unknown>>) : undefined),
      () => undefined
    );
    return config ? { ...info, config } : info;
  } catch {
    return undefined;
  }
}

interface LoadedModel {
  model_name?: string;
  recipe?: string;
  recipe_options?: Record<string, unknown>;
  /** Counted by the engine from the work it did (our build of Lemonade), e.g. device "CUDA0". */
  ran_on?: { device?: string; ops?: Record<string, number> };
}

/**
 * The backend `model` ran on: the engine's own count when it keeps one (our builds), else the backend Lemonade
 * was told to load it on, which is all that stock Lemonade reports.
 */
export async function loadedBackend(host: LemonadeHost, model: string): Promise<string | undefined> {
  try {
    const res = await askLemonade(host, '/api/v1/health');
    const health = (await res.json()) as { all_models_loaded?: LoadedModel[] };
    const loaded = health.all_models_loaded?.find(entry => entry.model_name === model);
    const backend = loaded?.recipe && loaded.recipe_options?.[`${loaded.recipe}_backend`];
    // Speech on the Neural Engine listens there and writes on the GPU: it ran there when the ANE did its part.
    const neural = Object.keys(loaded?.ran_on?.ops ?? {}).find(chip => reportedDevice(chip) === 'ane');
    if (backend === 'ane' && neural) return neural;
    const chip = loaded?.ran_on?.device;
    // LiteRT names its chip only "LiteRT-gpu" or "LiteRT-cpu": its GPU is named from the host's own OS.
    if (chip?.startsWith('LiteRT-')) {
      const onMac = /mac/i.test((await lemonadeInfo(host))?.['OS Version'] ?? '');
      return lemonadeDevice(chip.slice('LiteRT-'.length), onMac);
    }
    if (chip) return chip;
    if (typeof backend === 'string') return backend;
    // Loaded with no backend named (Kokoros keeps none): Lemonade ran it on its default backend, when installed.
    const recipe = loaded?.recipe && (await lemonadeInfo(host))?.recipes?.[loaded.recipe];
    const fallback = recipe && recipe.default_backend;
    return fallback && recipe.backends?.[fallback]?.state === 'installed' ? fallback : undefined;
  } catch {
    return undefined;
  }
}

/** Where a reply without a JSON body ran, as headers; nothing is claimed before the engine has said so. */
export function ranHeaders(ran: EngineRanOn): Record<string, string> {
  if (ran.device === 'unknown') return {};
  const moved = ran.fallback_from[0];
  return {
    'x-ogai-ran-runtime': ran.runtime,
    'x-ogai-ran-device': ran.device,
    ...(ran.build ? { 'x-ogai-ran-build': ran.build } : {}),
    ...(moved
      ? { 'x-ogai-fallback-from': `${moved.runtime}/${moved.device}`, 'x-ogai-fallback-reason': ascii(moved.reason) }
      : {})
  };
}

/** A reason as a header value: printable ASCII only, so any HTTP stack carries it. */
function ascii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?');
}

/** Why Lemonade refused, in its own words. */
export async function refusal(reply: Response): Promise<string> {
  const said = (await reply.json().catch(() => undefined)) as
    { error?: { message?: string } | string; detail?: string } | undefined;
  const error = said?.error;
  return (typeof error === 'string' ? error : error?.message) ?? said?.detail ?? `Lemonade answered ${reply.status}.`;
}

interface RefusedBody {
  error?: { code?: string; type?: string; message?: string };
}

/** Why a model did not load, from the engine's log. Undefined for any other refusal. */
export function whyNotLoaded(body: unknown, written: (() => string) | undefined): LoadFailure | undefined {
  const error = (body as RefusedBody | undefined)?.error;
  if (error?.code !== 'model_load_error' && error?.type !== 'model_load_error') return undefined;
  return written && loadFailure(written());
}

/** How to load a model on the planned chip, for the engines that run on more than one: LiteRT and Whisper. */
export function chipOption(recipe: string | undefined, device: string): Record<string, string> | undefined {
  if (recipe === 'litert') return { litert_backend: device === 'cpu' ? 'cpu' : 'gpu' };
  if (recipe === 'whispercpp') return { whispercpp_backend: device };
  return undefined;
}

/** What the engine answered, and the backend it says did the work. */
export interface EngineReply {
  body: Buffer;
  backend: string;
}

/** One finished answer for a caller's own screens; throws with Lemonade's own reason when there is none. */
export async function askEngine(
  host: LemonadeHost,
  type: EngineType,
  model: string,
  request: LemonadeBody,
  signal?: AbortSignal
): Promise<EngineReply> {
  const reply = await askLemonade(host, request.route ?? LEMONADE_ROUTES[type], {
    method: 'POST',
    headers: { 'content-type': request.contentType },
    body: request.body as unknown as RequestInit['body'],
    signal
  });
  if (!reply.ok) throw new Error(await refusal(reply));
  const body = Buffer.from(await reply.arrayBuffer());
  return { body, backend: (await loadedBackend(host, model)) ?? 'Unknown' };
}

/** A reply as a request log keeps it: pictures as pictures, not as one long word. */
function loggedReply(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.data)) return body;
  const data = (body.data as { b64_json?: unknown }[]).map(item =>
    typeof item.b64_json === 'string' ? { ...item, b64_json: `data:image/png;base64,${item.b64_json}` } : item
  );
  return { ...body, data };
}

/** Send the step to Lemonade, after loading the model on the planned chip where the engine needs telling. */
async function sendStep(
  host: LemonadeHost,
  step: RouteStep,
  type: EngineType,
  model: string,
  request: LemonadeBody,
  recipe: string | undefined,
  link: (id: string) => string,
  signal: AbortSignal
): Promise<Response> {
  const chip = chipOption(recipe, step.device);
  const placed = chip
    ? await askLemonade(host, '/api/v1/load', {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model_name: model, ...chip })
      })
    : undefined;
  if (placed && !placed.ok) return placed;
  const upstream = await askLemonade(host, request.route ?? LEMONADE_ROUTES[type], {
    method: 'POST',
    signal,
    headers: { 'content-type': request.contentType },
    body: request.body as unknown as RequestInit['body']
  });
  return type === 'video' ? finishedVideo(host, upstream, link, signal) : upstream;
}

/**
 * Run one planned step on Lemonade and say where it ran, from Lemonade's own health report. A pinned request
 * that ran somewhere its pin does not allow is refused. With `canMove` a failure is handed back instead of
 * answered, so the next step can do the work.
 */
export async function runOnLemonade(
  host: LemonadeHost,
  step: RouteStep,
  type: EngineType,
  model: string,
  request: LemonadeBody,
  res: http.ServerResponse,
  run: LemonadeRun = {}
): Promise<NotDone | undefined> {
  const { canMove = false, before = [], queue, log } = run;
  const recipe = run.recipe ?? host.recipes?.[model];
  const link =
    run.videoLink ??
    ((id: string) =>
      host.key
        ? `http://${res.req.headers.host}/v1/run/videos/${id}/content`
        : `${host.url}${LEMONADE_ROUTES.video}/${id}/content`);
  // A client that leaves stops the work on Lemonade too.
  const left = new AbortController();
  const leave = (): void => {
    if (!res.writableFinished) left.abort();
  };
  res.once('close', leave);
  let upstream: Response;
  const written = host.watchLog?.();
  try {
    upstream = await sendStep(host, step, type, model, request, recipe, link, left.signal);
  } catch (error) {
    // fetch says only "fetch failed"; the socket's own error (reset, refused, closed) is in its cause.
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    const why = cause?.code ?? cause?.message;
    const detail = why ? ` (${why})` : '';
    const message = `Lemonade did not answer: ${(error as Error).message}${detail}`;
    log?.finish?.(undefined, error, left.signal.aborted);
    if (canMove && !left.signal.aborted) return { status: 502, message, type: 'engine_unavailable' };
    send(res, 502, { error: { message, type: 'engine_unavailable' } });
    return undefined;
  }
  if (canMove && !upstream.ok) {
    const cause = whyNotLoaded(
      await upstream
        .clone()
        .json()
        .catch(() => undefined),
      written
    );
    const message = cause?.reason ?? (await refusal(upstream));
    log?.finish?.(undefined, new Error(message));
    return { status: upstream.status, message, type: 'refused', ...(cause ? { code: cause.code } : {}) };
  }
  const offered = type === 'chat' ? toolsIn(request.body) : undefined;
  const contentType = upstream.headers.get('content-type') ?? '';
  const live = upstream.ok && upstream.body && contentType.startsWith('text/event-stream');
  // A live reply is passed on as it comes; the model is loaded by its first byte, so its device is known.
  const reply = live ? undefined : Buffer.from(await upstream.arrayBuffer());
  const engine = (recipe && RECIPE_ENGINE[recipe]) || hostedEngine(step);
  // The full record: earlier moves first, then the queue's part.
  const record = (backend: string | undefined): EngineRanOn => {
    const ran = engineRanOn(
      { runtime: engine, device: step.device },
      backend,
      undefined,
      engine,
      undefined,
      host.build
    );
    return {
      ...ran,
      ...(before.length ? { fallback_from: [...before, ...ran.fallback_from] } : {}),
      ...(queue ? { queued_ms: queue.queued_ms, slot: queue.slot } : {})
    };
  };
  const backend = await loadedBackend(host, model);
  const ranOn = record(backend);
  if (backend) log?.update?.({ backend, metrics: { engine: 'lemonade' } });
  const headers = {
    ...ranHeaders(ranOn),
    ...(queue
      ? { 'x-ogai-queued-ms': String(queue.queued_ms), 'x-ogai-slot': String(queue.slot), 'x-ogai-lane': queue.lane }
      : {})
  };
  if (upstream.ok && run.pinMissed?.(ranOn)) {
    left.abort();
    const message = `Pinned to ${step.device}, but the engine ran it on ${ranOn.device}.`;
    log?.finish?.(undefined, new Error(message));
    send(res, 409, { error: { message, type: 'engine_pin_not_met' }, ran_on: ranOn });
    return undefined;
  }
  if (!reply) {
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache', ...headers });
    const tap = run.observe ? new PassThrough() : undefined;
    if (tap) run.observe?.(Object.assign(tap, { headers: { 'content-type': contentType }, statusCode: 200 }), res);
    // The engine's count is complete once the reply is: the last frame says where all of it ran.
    await relayEvents(
      upstream.body as WebStream,
      res,
      tap,
      async () => record((await loadedBackend(host, model)) ?? backend),
      model,
      offered
    );
    return undefined;
  }
  if (upstream.ok && contentType.startsWith('audio/')) {
    log?.finish?.({ audio: `data:${contentType.split(';')[0]};base64,${reply.toString('base64')}` });
    // Audio has no JSON body to carry the record: headers say where it ran.
    res.writeHead(200, { 'Content-Type': contentType, ...headers });
    res.end(reply);
    return undefined;
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(reply.toString('utf8')) as Record<string, unknown>;
  } catch {
    const said = reply.toString('utf8');
    body = upstream.ok
      ? { raw: said }
      : { error: { message: said || `HTTP ${upstream.status}`, type: 'server_error' } };
  }
  const read = upstream.ok ? await request.read?.(body) : undefined;
  if (read && 'next' in read && !left.signal.aborted) {
    res.off('close', leave);
    return runOnLemonade(host, step, type, model, read.next, res, run);
  }
  if (read && 'refused' in read) {
    log?.finish?.(undefined, new Error(read.refused.message));
    return read.refused;
  }
  if (read && 'answer' in read) body = read.answer;
  if (upstream.ok) body = withWrittenCalls(body, offered);
  const cause = upstream.ok ? undefined : whyNotLoaded(body, written);
  if (cause)
    body.error = { message: cause.reason, type: 'model_load_error', code: 'model_load_error', cause: cause.code };
  // Whisper puts each segment on its own line; the reply is one line.
  if (type === 'stt' && typeof body.text === 'string') body.text = body.text.replace(/\s+/g, ' ').trim();
  log?.finish?.(loggedReply(body), upstream.ok ? undefined : new Error(cause?.reason ?? `HTTP ${upstream.status}`));
  const status = upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status;
  send(res, status, { ...body, ...(upstream.ok ? request.notes : {}), ran_on: ranOn }, headers);
  return undefined;
}

/** The names of the tools a chat request offers, read from the request as it is sent. */
export function toolsIn(body: string | Uint8Array): Offered {
  const text = typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
  if (!text.includes('"tool')) return undefined;
  try {
    return offeredTools(JSON.parse(text) as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

const CUT_SHORT = {
  message: 'The engine stopped before the reply was finished.',
  type: 'server_error',
  code: 'engine_stopped'
};

/**
 * Pass server-sent events on as they come, but hold back the closing `[DONE]`: before it goes one more frame,
 * `{"object":"chat.completion.chunk","choices":[],"ran_on":{...}}`, so a streaming client learns where it ran.
 * A reply the engine did not finish ends with an error instead, so half an answer is never taken for a whole one.
 * With `model`, every frame names the model that way: llama.cpp names it by its file's full path on this computer.
 * With the tools that were `offered`, a call the model wrote as text goes out as a call.
 */
export async function relayEvents(
  body: WebStream,
  res: http.ServerResponse,
  tap: PassThrough | undefined,
  ranOn: () => Promise<EngineRanOn>,
  model?: string,
  offered?: Offered
): Promise<void> {
  // Inside a reply's text the quotes are escaped, so only the frame's own field matches.
  const named = (event: string): string =>
    model === undefined
      ? event
      : event.replace(/"model":\s*"(?:[^"\\]|\\.)*"/, () => `"model":${JSON.stringify(model)}`);
  const written = new WrittenCallFrames(offered);
  const read = (event: string): string => {
    const sent = offered ? /^data:\s*(\{.*\})\s*$/m.exec(event)?.[1] : undefined;
    if (!sent) return named(event);
    try {
      return named(`data: ${JSON.stringify(written.frame(JSON.parse(sent) as Record<string, unknown>))}`);
    } catch {
      return named(event);
    }
  };
  const decoder = new TextDecoder();
  let pending = '';
  let cut = false;
  try {
    for await (const chunk of Readable.fromWeb(body)) {
      tap?.write(chunk);
      pending += decoder.decode(chunk as Uint8Array, { stream: true });
      let end: number;
      while ((end = pending.search(/\r?\n\r?\n/)) !== -1) {
        const event = pending.slice(0, end);
        pending = pending.slice(end).replace(/^\r?\n\r?\n/, '');
        if (!/^data:\s*\[DONE\]\s*$/m.test(event)) res.write(`${read(event)}\n\n`);
      }
    }
  } catch {
    cut = true;
  }
  if (pending.trim() && !/^data:\s*\[DONE\]/m.test(pending)) res.write(`${read(pending)}\n\n`);
  const held = written.rest();
  if (held) res.write(named(`data: ${JSON.stringify(held)}\n\n`));
  if (!res.destroyed) {
    const ran_on = await ranOn();
    if (cut) res.write(`data: ${JSON.stringify({ error: CUT_SHORT, ran_on })}\n\n`);
    else {
      res.write(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [], ran_on })}\n\n`);
      res.write('data: [DONE]\n\n');
    }
  }
  tap?.end();
  res.end();
}
