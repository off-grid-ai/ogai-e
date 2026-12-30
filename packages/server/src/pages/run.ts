// Answers a request to read a page: with the reader the computer comes with, or with a model on ort-server.
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { EngineRanOn, Lease, OcrAsk, OcrPage, RouteStep, Scheduler } from '@ogai/router';
import { engineRanOn, schedulerErrorResponse } from '@ogai/router';
import { ask, loadedBackend, ranHeaders, send, type LemonadeHost } from '../lemonade-run.js';
import { workFolder } from '../speech/upload.js';
import type { OwnReader } from './own.js';

const ROUTE = '/read';

type Moves = EngineRanOn['fallback_from'];

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

const answer = (model: string, pages: OcrPage[], ranOn: EngineRanOn): object => ({
  model,
  text: pages.map(({ text }) => text).join('\n\n'),
  pages,
  ran_on: ranOn
});

interface OwnRun {
  asked: OcrAsk;
  res: http.ServerResponse;
  left: AbortSignal;
  headers: Record<string, string>;
  /** The caller named this reader, so nothing else may read instead. */
  named: boolean;
}

/** Undefined once it has answered. A move when it could not read, for the model that reads instead. */
export async function answerOwnReader(reader: OwnReader, run: OwnRun): Promise<Moves[number] | undefined> {
  const { asked, res, left, headers } = run;
  if (asked.pdf && !reader.readsPdf) throw refuse(501, NO_PDF);
  const file = path.join(await workFolder(res), asked.pdf ? 'page.pdf' : 'page.png');
  await fs.promises.writeFile(file, Buffer.from(asked.pdf ?? asked.image ?? '', 'base64'));
  const planned = { runtime: reader.id, device: reader.device === 'unknown' ? ('cpu' as const) : reader.device };
  try {
    const pages = await reader.read(asked, file, left);
    const ranOn: EngineRanOn = { runtime: reader.id, device: reader.device, planned, fallback_from: [] };
    send(res, 200, answer(reader.id, pages, ranOn), headers);
    return undefined;
  } catch (error) {
    if (left.aborted) return undefined;
    // The end of what a program says holds the reason; its command line comes first.
    const reason = String((error as { stderr?: string }).stderr || (error as Error).message)
      .trim()
      .slice(-300);
    if (run.named || asked.pdf) throw refuse(502, `${reader.id} could not read it: ${reason}`);
    return { ...planned, reason };
  }
}

const NO_PDF = 'A PDF can only be read by a Mac\'s own reader. Send each scanned page as a picture in "image".';

interface PageHost {
  lemonade: LemonadeHost;
  scheduler: Scheduler;
  /** The model in memory on this chip, or false when it will not load there. */
  placed(device: string): Promise<boolean>;
  engineOf(model: string): Promise<LemonadeHost>;
}

interface PageRun {
  model: string;
  asked: OcrAsk;
  steps: RouteStep[];
  pinned: boolean;
  caller: string;
  before: Moves;
  left: AbortSignal;
  headers: Record<string, string>;
}

export async function answerPage(host: PageHost, run: PageRun, res: http.ServerResponse): Promise<void> {
  const { model, asked, steps, left, headers } = run;
  if (asked.pdf) throw refuse(501, NO_PDF);
  const picture = Buffer.from(asked.image ?? '', 'base64');
  const moves = [...run.before];
  for (const step of steps) {
    let lease: Lease;
    try {
      lease = await host.scheduler.acquire({
        steps: [step],
        type: 'ocr',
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
      const reply = await ask(await host.engineOf(model), ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: picture,
        signal: left
      });
      const said = (await reply.json()) as Omit<OcrPage, 'page'> & { error?: string };
      if (reply.status === 400) throw refuse(400, said.error ?? 'The picture could not be read.');
      if (!reply.ok) throw new Error(said.error ?? `The engine answered ${reply.status}.`);
      const backend = await loadedBackend(host.lemonade, model);
      const ran = engineRanOn({ runtime: 'onnxruntime', device: step.device }, backend, undefined, 'onnxruntime');
      if (run.pinned && ran.device !== 'unknown' && ran.device !== step.device)
        throw refuse(409, `Pinned to ${step.device}, but the engine ran it on ${ran.device}.`);
      const { queued_ms, slot } = lease;
      const ranOn = { ...ran, fallback_from: [...moves, ...ran.fallback_from], queued_ms, slot };
      return send(res, 200, answer(model, [{ page: 1, ...said }], ranOn), { ...headers, ...ranHeaders(ranOn) });
    } catch (error) {
      if (left.aborted) return;
      if ((error as { status?: number }).status) throw error;
      moves.push({ runtime: 'onnxruntime', device: step.device, reason: (error as Error).message });
    } finally {
      lease.release();
    }
  }
  const message = moves.at(-1)?.reason ?? 'No chip here can read it.';
  send(res, 502, { error: { message, type: 'server_error' }, fallback_from: moves }, headers);
}
