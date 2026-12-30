// Answers a request to read a page: with the reader the computer comes with, or with a model on ort-server.
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { EngineRanOn, OcrAsk, OcrPage } from '@ogai/router';
import { send } from '../lemonade-run.js';
import { refuse, type Moves, type OnnxRun } from '../onnx-route.js';
import { workFolder } from '../speech/upload.js';
import type { OwnReader } from './own.js';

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

/** What the page reader takes, and the reply from what it said. */
export function pageRun(model: string, { image, pdf }: OcrAsk): Pick<OnnxRun<ModelPage>, 'route' | 'body' | 'answer'> {
  if (pdf) throw refuse(501, NO_PDF);
  return {
    route: '/read',
    body: Buffer.from(image ?? '', 'base64'),
    answer: (said, ranOn) => answer(model, [{ page: 1, ...said }], ranOn)
  };
}

type ModelPage = Omit<OcrPage, 'page'>;
