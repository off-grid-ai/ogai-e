// Running one planned step on Lemonade lives in @ogai/router/lemonade, shared with the Off Grid AI desktop app, so
// both answer /v1/run with one implementation. This file adds what only this server needs.
import { Agent, fetch as undiciFetch } from 'undici';
import {
  askLemonade,
  runOnLemonade as runStep,
  type LemonadeBody,
  type LemonadeHost,
  type LemonadeRun as SharedRun,
  type NotDone
} from '@ogai/router/lemonade';
import type { EngineType, RouteStep } from '@ogai/router';
import type http from 'node:http';

export {
  lemonadeInfo,
  loadedBackend,
  ranHeaders,
  send,
  sendLemonadeVideo,
  whyNotLoaded,
  LEMONADE_ROUTES,
  RECIPE_ENGINE,
  type LemonadeBody,
  type LemonadeHost,
  type LemonadeRead,
  type NotDone
} from '@ogai/router/lemonade';

/**
 * Lemonade runs on this machine, and a pull or a long generation can keep it quiet for many minutes before it
 * answers. fetch gives up after five by default, so calls to Lemonade wait as long as the work takes.
 */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

/** The Lemonade this server started: every call to it waits as long as the work takes. */
export function localHost(url: string, key: string): LemonadeHost {
  return { url, key, fetch: patientFetch };
}

/**
 * fetch and its Agent have to come from the same undici: Node 22 and 24 carry an older one, and their own fetch
 * refuses this Agent. A form is written out first, because undici does not know Node's FormData as its own.
 */
export const patientFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const { body, ...rest } = init;
  const headers = new Headers(init.headers);
  let bytes: Uint8Array | undefined;
  if (body != null) {
    const written = new Request(url, { ...init, signal: null });
    const type = written.headers.get('content-type');
    if (type) headers.set('content-type', type);
    bytes = new Uint8Array(await written.arrayBuffer());
  }
  const sent = { ...rest, headers: Object.fromEntries(headers), body: bytes, dispatcher: patient };
  return (await undiciFetch(url, sent)) as unknown as Response;
};

export const ask = askLemonade;

export interface LemonadeRun extends Omit<SharedRun, 'pinMissed' | 'observe' | 'log'> {
  /** A pinned engine or device: a reply from another device is refused, not passed on. */
  pinned?: boolean;
}

/** Run one planned step. A clip's link comes back through this server, which holds Lemonade's key. */
export function runOnLemonade(
  host: LemonadeHost,
  step: RouteStep,
  type: EngineType,
  model: string,
  request: LemonadeBody,
  res: http.ServerResponse,
  { pinned = false, videoLink = id => `/v1/videos/${id}/content`, ...run }: LemonadeRun = {}
): Promise<NotDone | undefined> {
  return runStep(host, step, type, model, request, res, {
    ...run,
    videoLink,
    ...(pinned ? { pinMissed: ran => ran.device !== 'unknown' && ran.device !== step.device } : {})
  });
}
