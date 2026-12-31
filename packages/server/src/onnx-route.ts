// One request to a route of ort-server's own, on the first of the planned chips that can take it.
import type http from 'node:http';
import type { EngineRanOn, EngineType, Lease, RouteStep, Scheduler } from '@ogai/router';
import { engineRanOn, schedulerErrorResponse } from '@ogai/router';
import { ask, loadedBackend, ranHeaders, send, type LemonadeHost } from './lemonade-run.js';

export type Moves = EngineRanOn['fallback_from'];

export const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

export interface OnnxHost {
  lemonade: LemonadeHost;
  scheduler: Scheduler;
  /** The model in memory on this chip, or false when it will not load there. */
  placed(device: string): Promise<boolean>;
  engineOf(model: string): Promise<LemonadeHost>;
}

export interface OnnxRun<Said> {
  type: EngineType;
  model: string;
  /** The engine's own route, and the bytes it takes. */
  route: string;
  body: Uint8Array;
  /** The reply to the caller, from what the engine said. */
  answer(said: Said, ranOn: EngineRanOn): object;
  steps: RouteStep[];
  pinned: boolean;
  caller: string;
  before: Moves;
  left: AbortSignal;
  headers: Record<string, string>;
}

export async function answerOnnx<Said>(host: OnnxHost, run: OnnxRun<Said>, res: http.ServerResponse): Promise<void> {
  const { type, model, steps, left, headers } = run;
  const moves = [...run.before];
  for (const step of steps) {
    let lease: Lease;
    try {
      lease = await host.scheduler.acquire({
        steps: [step],
        type,
        model,
        allowFallbacks: false,
        caller: run.caller,
        priority: 'default',
        signal: left
      });
    } catch (error) {
      if (left.aborted) return;
      const busy = schedulerErrorResponse(error);
      if (!busy) throw error;
      return send(res, busy.status, busy.body, { ...headers, ...busy.headers });
    }
    try {
      if (!(await host.placed(step.device))) throw new Error(`could not load ${model} on ${step.device}`);
      const reply = await ask(await host.engineOf(model), run.route, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: run.body,
        signal: left
      });
      const said = (await reply.json()) as Said & { error?: string };
      if (reply.status === 400) throw refuse(400, said.error ?? 'The engine could not read what was sent.');
      if (!reply.ok) throw new Error(said.error ?? `The engine answered ${reply.status}.`);
      const backend = await loadedBackend(host.lemonade, model);
      const ran = engineRanOn({ runtime: 'onnxruntime', device: step.device }, backend, undefined, 'onnxruntime');
      if (run.pinned && ran.device !== 'unknown' && ran.device !== step.device)
        throw refuse(409, `Pinned to ${step.device}, but the engine ran it on ${ran.device}.`);
      const { queued_ms, slot } = lease;
      const ranOn = { ...ran, fallback_from: [...moves, ...ran.fallback_from], queued_ms, slot };
      return send(res, 200, run.answer(said, ranOn), { ...headers, ...ranHeaders(ranOn) });
    } catch (error) {
      if (left.aborted) return;
      if ((error as { status?: number }).status) throw error;
      moves.push({ runtime: 'onnxruntime', device: step.device, reason: (error as Error).message });
    } finally {
      lease.release();
    }
  }
  const message = moves.at(-1)?.reason ?? `No chip here can run ${model}.`;
  send(res, 502, { error: { message, type: 'server_error' }, fallback_from: moves }, headers);
}
