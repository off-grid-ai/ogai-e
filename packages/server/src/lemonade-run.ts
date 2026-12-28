// Running one planned step on Lemonade and saying where it ran. Moved here from the Off Grid AI desktop app's
// model server (src/main/model-server/lemonade-host.ts), so the desktop and this server answer /v1/run alike.
import type http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import { Agent } from 'undici';
import {
  engineRanOn,
  hostedEngine,
  lemonadeDevice,
  reportedDevice,
  type EngineRanOn,
  type EngineType,
  type LemonadeSystemInfo,
  type RouteStep
} from '@ogai/router';

/** Where Lemonade is, and its LEMONADE_API_KEY when it is locked. */
export interface LemonadeHost {
  url: string;
  key?: string;
  /** Started by us from our own pack, so its engine builds are ours. */
  ours?: boolean;
  /** The pack's version, for `ran_on.build`. */
  build?: string;
}

/** A pooled connection Lemonade had already closed: the request never reached it, so sending it again is safe. */
function staleConnection(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  return code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE';
}

/**
 * Lemonade runs on this machine, and a pull or a long generation can keep it quiet for many minutes before it
 * answers. fetch gives up after five by default, so calls to Lemonade wait as long as the work takes.
 */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

/** Ask Lemonade. A connection it closed in the meantime is retried once, before any reply has come. */
export async function ask(host: LemonadeHost, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (host.key) headers.set('authorization', `Bearer ${host.key}`);
  const sent = { ...init, headers, dispatcher: patient } as unknown as RequestInit;
  try {
    return await fetch(`${host.url}${path}`, sent);
  } catch (error) {
    if (!staleConnection(error) || init.signal?.aborted) throw error;
    return fetch(`${host.url}${path}`, sent);
  }
}

/** Lemonade's OpenAI-style route for each type. */
export const LEMONADE_ROUTES: Record<EngineType, string> = {
  chat: '/api/v1/chat/completions',
  embed: '/api/v1/embeddings',
  rerank: '/api/v1/rerank',
  image: '/api/v1/images/generations',
  stt: '/api/v1/audio/transcriptions',
  tts: '/api/v1/audio/speech',
  video: '/api/v1/videos'
};

const VIDEO_POLL_MS = 1_000;

/** A request body ready to send: JSON, or the multipart form a transcription needs. */
export interface LemonadeBody {
  body: string | Uint8Array;
  contentType: string;
}

/** What a JSON reply's `url` should point at: a client never holds Lemonade's key, so clips come through us. */
export type VideoLink = (id: string) => string;

/** Lemonade answers a video with a job: wait for it, then return the finished job with a link to the clip. */
async function finishedVideo(
  host: LemonadeHost,
  submitted: Response,
  link: VideoLink,
  signal: AbortSignal
): Promise<Response> {
  if (!submitted.ok) return submitted;
  const { id } = (await submitted.json()) as { id: string };
  for (;;) {
    const res = await ask(host, `${LEMONADE_ROUTES.video}/${id}`, { signal });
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

/** A finished clip's bytes, fetched with Lemonade's key. */
export async function sendLemonadeVideo(host: LemonadeHost, id: string, res: http.ServerResponse): Promise<void> {
  const clip = await ask(host, `${LEMONADE_ROUTES.video}/${encodeURIComponent(id)}/content`).catch(() => undefined);
  if (!clip?.ok || !clip.body) {
    send(res, clip ? 404 : 502, {
      error: { message: clip ? `No finished video ${id}.` : 'Lemonade did not answer.', type: 'invalid_request_error' }
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': clip.headers.get('content-type') ?? 'video/webm' });
  await pipeline(Readable.fromWeb(clip.body), res).catch(() => undefined);
}

/** Lemonade's own probe of what it can run here, with its config: a recipe pinned to one backend runs only there. */
export async function lemonadeInfo(host: LemonadeHost): Promise<LemonadeSystemInfo | undefined> {
  try {
    const res = await ask(host, '/api/v1/system-info');
    if (!res.ok) return undefined;
    const info = (await res.json()) as LemonadeSystemInfo;
    const config = await ask(host, '/internal/config').then(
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
 * The backend `model` ran on: the engine's own count when it keeps one (our builds), else the backend
 * Lemonade was told to load it on, which is all that stock Lemonade reports.
 */
export async function loadedBackend(host: LemonadeHost, model: string): Promise<string | undefined> {
  try {
    const res = await ask(host, '/api/v1/health');
    const health = (await res.json()) as { all_models_loaded?: LoadedModel[] };
    const loaded = health.all_models_loaded?.find(entry => entry.model_name === model);
    const backend = loaded?.recipe && loaded.recipe_options?.[`${loaded.recipe}_backend`];
    // Speech on the Neural Engine listens there and writes on the GPU: it ran there when the ANE did its part.
    const neural = Object.keys(loaded?.ran_on?.ops ?? {}).find(chip => reportedDevice(chip) === 'ane');
    if (backend === 'ane' && neural) return neural;
    const chip = loaded?.ran_on?.device;
    if (chip?.startsWith('LiteRT-')) {
      const onMac = /mac/i.test((await lemonadeInfo(host))?.['OS Version'] ?? '');
      return lemonadeDevice(chip.slice('LiteRT-'.length), onMac);
    }
    if (chip) return chip;
    return typeof backend === 'string' ? backend : undefined;
  } catch {
    return undefined;
  }
}

/** Where a reply without a JSON body ran, as headers; nothing is claimed before the engine has said so. */
export function ranHeaders(ran: EngineRanOn): Record<string, string> {
  if (ran.device === 'unknown') return {};
  const moved = ran.fallback_from[0];
  const ascii = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
  return {
    'x-ogai-ran-runtime': ran.runtime,
    'x-ogai-ran-device': ran.device,
    ...(ran.build ? { 'x-ogai-ran-build': ran.build } : {}),
    ...(moved
      ? { 'x-ogai-fallback-from': `${moved.runtime}/${moved.device}`, 'x-ogai-fallback-reason': ascii(moved.reason) }
      : {})
  };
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

/** Why Lemonade refused, in its own words. */
async function refusal(reply: Response): Promise<string> {
  const said = (await reply.json().catch(() => undefined)) as
    { error?: { message?: string } | string; detail?: string } | undefined;
  const error = said?.error;
  return (typeof error === 'string' ? error : error?.message) ?? said?.detail ?? `Lemonade answered ${reply.status}.`;
}

/** How to load a model on the planned chip, for the engines that run on more than one: LiteRT, and speech on a Mac. */
function chipOption(recipe: string | undefined, device: string): Record<string, string> | undefined {
  if (recipe === 'litert') return { litert_backend: device === 'cpu' ? 'cpu' : 'gpu' };
  if (recipe === 'whispercpp' && (device === 'ane' || device === 'metal')) return { whispercpp_backend: device };
  return undefined;
}

/** The engine behind each Lemonade recipe. */
export const RECIPE_ENGINE: Record<string, string> = {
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

/** Why the step did not do the work; nothing has been answered yet, so the next step can. */
export interface NotDone {
  status: number;
  message: string;
  type: string;
}

export interface LemonadeRun {
  /** The model's Lemonade recipe, when known. */
  recipe?: string;
  /** A pinned engine or device: a reply from another device is refused, not passed on. */
  pinned?: boolean;
  /** Another step can take over: a failure is handed back, not answered. */
  canMove?: boolean;
  /** Moves made before this step, listed first in `ran_on.fallback_from`. */
  before?: EngineRanOn['fallback_from'];
  /** The scheduler's slot for this step: how long it queued, which slot and lane ran it. */
  queue?: { queued_ms: number; slot: number; lane: string };
  videoLink?: VideoLink;
}

/**
 * Run one planned step on Lemonade and say where it ran, from Lemonade's own health report. With `canMove`
 * a failure is handed back instead of answered, so the next step can do the work.
 */
export async function runOnLemonade(
  host: LemonadeHost,
  step: RouteStep,
  type: EngineType,
  model: string,
  request: LemonadeBody,
  res: http.ServerResponse,
  {
    recipe,
    pinned = false,
    canMove = false,
    before = [],
    queue,
    videoLink = id => `/v1/videos/${id}/content`
  }: LemonadeRun = {}
): Promise<NotDone | undefined> {
  // The full record: earlier moves first, then the queue's part.
  const record = (ran: EngineRanOn): EngineRanOn => ({
    ...ran,
    ...(before.length ? { fallback_from: [...before, ...ran.fallback_from] } : {}),
    ...(queue ? { queued_ms: queue.queued_ms, slot: queue.slot } : {})
  });
  const queueHeaders: Record<string, string> = queue
    ? { 'x-ogai-queued-ms': String(queue.queued_ms), 'x-ogai-slot': String(queue.slot), 'x-ogai-lane': queue.lane }
    : {};
  // A client that leaves stops the work on Lemonade too.
  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  let upstream: Response;
  try {
    const chip = chipOption(recipe, step.device);
    const placed = chip
      ? await ask(host, '/api/v1/load', {
          method: 'POST',
          signal: left.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model_name: model, ...chip })
        })
      : undefined;
    upstream =
      placed && !placed.ok
        ? placed
        : await ask(host, LEMONADE_ROUTES[type], {
            method: 'POST',
            signal: left.signal,
            headers: { 'content-type': request.contentType },
            body: request.body as unknown as RequestInit['body']
          });
    if (type === 'video') upstream = await finishedVideo(host, upstream, videoLink, left.signal);
  } catch (error) {
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    const why = cause?.code ?? cause?.message;
    const detail = why ? ` (${why})` : '';
    const message = `Lemonade did not answer: ${(error as Error).message}${detail}`;
    if (canMove && !left.signal.aborted) return { status: 502, message, type: 'engine_unavailable' };
    send(res, 502, { error: { message, type: 'engine_unavailable' } });
    return undefined;
  }
  if (!upstream.ok && canMove) return { status: upstream.status, message: await refusal(upstream), type: 'refused' };
  const contentType = upstream.headers.get('content-type') ?? '';
  const live = upstream.ok && upstream.body && contentType.startsWith('text/event-stream');
  // A live reply is passed on as it comes; the model is loaded by its first byte, so its device is known.
  const reply = live ? undefined : Buffer.from(await upstream.arrayBuffer());
  const backend = await loadedBackend(host, model);
  // Lemonade is the host; the reply names the engine that did the work (llama.cpp, sd.cpp, whisper.cpp...).
  const engine = (recipe && RECIPE_ENGINE[recipe]) || hostedEngine(step);
  const ran = engineRanOn({ runtime: engine, device: step.device }, backend, undefined, engine, undefined, host.build);
  const ranOn = record(ran);
  if (upstream.ok && pinned && ranOn.device !== 'unknown' && ranOn.device !== step.device) {
    left.abort();
    send(res, 409, {
      error: {
        message: `Pinned to ${step.device}, but the engine ran it on ${ranOn.device}.`,
        type: 'engine_pin_not_met'
      },
      ran_on: ranOn
    });
    return undefined;
  }
  if (!reply) {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      ...ranHeaders(ranOn),
      ...queueHeaders
    });
    await relayEvents(upstream.body as WebStream, res, async () => {
      // The engine's count is complete once the reply is: the last frame says where all of it ran.
      const after = await loadedBackend(host, model);
      const final = engineRanOn(
        { runtime: engine, device: step.device },
        after ?? backend,
        undefined,
        engine,
        undefined,
        host.build
      );
      return record(final);
    });
    return undefined;
  }
  if (upstream.ok && contentType.startsWith('audio/')) {
    // Audio has no JSON body to carry the record: headers say where it ran.
    res.writeHead(200, { 'Content-Type': contentType, ...ranHeaders(ranOn), ...queueHeaders });
    res.end(reply);
    return undefined;
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(reply.toString('utf8')) as Record<string, unknown>;
  } catch {
    body = { raw: reply.toString('utf8') };
  }
  // Whisper puts each segment on its own line; the reply is one line.
  if (type === 'stt' && typeof body.text === 'string') body.text = body.text.replace(/\s+/g, ' ').trim();
  send(res, upstream.status, { ...body, ran_on: ranOn }, { ...ranHeaders(ranOn), ...queueHeaders });
  return undefined;
}

/**
 * Pass server-sent events on as they come, but hold back the closing `[DONE]`: before it goes one more frame,
 * `{"object":"chat.completion.chunk","choices":[],"ran_on":{...}}`, so a streaming client learns where it ran.
 */
async function relayEvents(
  body: WebStream,
  res: http.ServerResponse,
  ranOn: () => Promise<EngineRanOn>
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for await (const chunk of Readable.fromWeb(body)) {
      pending += decoder.decode(chunk as Uint8Array, { stream: true });
      let end: number;
      while ((end = pending.search(/\r?\n\r?\n/)) !== -1) {
        const event = pending.slice(0, end);
        pending = pending.slice(end).replace(/^\r?\n\r?\n/, '');
        if (!/^data:\s*\[DONE\]\s*$/m.test(event)) res.write(`${event}\n\n`);
      }
    }
  } catch {
    // The engine or the client hung up: say where it ran with what came.
  }
  if (pending.trim() && !/^data:\s*\[DONE\]/m.test(pending)) res.write(`${pending}\n\n`);
  if (!res.destroyed) {
    res.write(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [], ran_on: await ranOn() })}\n\n`);
    res.write('data: [DONE]\n\n');
  }
  res.end();
}
