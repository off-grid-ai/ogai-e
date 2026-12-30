// A request for a label that a Kev model answers.
import type http from 'node:http';
import type { EngineDevice, EngineRanOn, EngineRequest, Lease, RouteStep, Scheduler } from '@ogai/router';
import { labelItems, readLabelQuestion, schedulerErrorResponse } from '@ogai/router';
import { ranHeaders, send } from '../lemonade-run.js';
import { KEV_CHIPS, KEV_RECIPE, type Kev } from './kev.js';

interface Run {
  model: string;
  request: EngineRequest;
  caller: string;
  headers: Record<string, string>;
}

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** The chip the caller wants, when it is one Kev can run on. */
function wanted({ device, provider }: EngineRequest): EngineDevice | undefined {
  return device ?? provider?.prefer_devices?.find(chip => KEV_CHIPS.includes(chip));
}

export async function answerKev(kev: Kev, scheduler: Scheduler, run: Run, res: http.ServerResponse): Promise<void> {
  const { model, request, headers } = run;
  const question = readLabelQuestion(request.input);
  if (!question.ok) throw refuse(400, question.error);
  const pinned = request.device !== undefined && request.provider?.allow_fallbacks !== true;
  const chip = wanted(request);
  if (pinned && !KEV_CHIPS.includes(request.device!)) throw refuse(422, `Kev does not run on ${request.device}.`);
  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  const asked = chip && KEV_CHIPS.includes(chip) ? chip : 'auto';
  // The lane is Kev's own: it answers one question at a time, on whichever chip it is.
  const step: RouteStep = { runtime: KEV_RECIPE, device: chip ?? 'cpu', format: 'safetensors', bytes: 0 };
  let lease: Lease;
  try {
    lease = await scheduler.acquire({
      steps: [step],
      type: 'label',
      model,
      allowFallbacks: false,
      caller: run.caller,
      priority: 'default',
      signal: left.signal
    });
  } catch (error) {
    const busy = schedulerErrorResponse(error);
    if (busy) return send(res, busy.status, busy.body, { ...headers, ...busy.headers });
    if (left.signal.aborted) return;
    throw error;
  }
  try {
    const { chances, device } = await kev.decide(model, question.value, asked, left.signal);
    if (pinned && device !== request.device)
      throw refuse(409, `Pinned to ${request.device}, but Kev runs on ${device} here.`);
    const items = labelItems(question.value.labels, chances);
    if (!items) throw refuse(502, 'The model did not pick any of the labels.');
    const planned = { runtime: KEV_RECIPE, device: (chip ?? device) as EngineDevice };
    const moved = chip !== undefined && chip !== device;
    const ranOn: EngineRanOn = {
      runtime: KEV_RECIPE,
      device: device as EngineRanOn['device'],
      planned,
      fallback_from: moved ? [{ ...planned, reason: `Kev can't use ${chip} on this computer.` }] : [],
      queued_ms: lease.queued_ms,
      slot: lease.slot
    };
    send(res, 200, { model, items, ran_on: ranOn }, { ...headers, ...ranHeaders(ranOn) });
  } catch (error) {
    if (!left.signal.aborted) throw error;
  } finally {
    lease.release();
  }
}
