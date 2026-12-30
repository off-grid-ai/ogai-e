// Who speaks when: pyannote's Community-1 through a small program of ours, in the engine folder with its models. It reads
// one recording and ends, so nothing stays in memory.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import type { EngineRequest, LabelItem, Lease, RouteStep, Scheduler } from '@ogai/router';
import { schedulerErrorResponse } from '@ogai/router';
import { ranHeaders, send } from '../lemonade-run.js';
import { refuse } from '../onnx-route.js';
import { quietEnv } from '../reports-off.js';
import { samplesOf, writeWav } from '../speech/recording.js';
import { recordingIn } from '../speech/transcribe.js';
import { workFolder } from '../speech/upload.js';

const run = promisify(execFile);

export const SPEAKERS = 'speakers';
/** An hour takes a few minutes. A damaged file must not keep it busy for ever. */
const WITHIN_MS = 30 * 60_000;
const MOST_OUTPUT = 64 * 1024 * 1024;
/** One recording at a time: it uses every core, and two at once ran 30 times slower. */
const STEP: RouteStep = { runtime: 'speakrs', device: 'cpu', format: 'safetensors', bytes: 0 };

export interface SpeakersProgram {
  program: string;
  models: string;
}

/** Where the engine folder keeps the program and its models. */
export function speakersProgram(engineDir: string): SpeakersProgram | undefined {
  const dir = path.join(engineDir, 'bin', 'speaker-diarize');
  const program = path.join(dir, `speaker-diarize${process.platform === 'win32' ? '.exe' : ''}`);
  const models = path.join(dir, 'models');
  return fs.existsSync(program) && fs.existsSync(models) ? { program, models } : undefined;
}

/** Whether this is about the people in a recording. Sound needs no model named: nothing else gives labels to it. */
export const asksForSpeakers = ({ type, model, input }: EngineRequest): boolean =>
  type === 'label' && (model === SPEAKERS || (!model && input.audio !== undefined));

interface Host {
  speakers: SpeakersProgram | undefined;
  ffmpeg: string | undefined;
  scheduler: Scheduler;
}

interface Asked {
  request: EngineRequest;
  caller: string;
  headers: Record<string, string>;
}

/** What the program prints. */
interface Heard {
  turns: { start: number; end: number; speaker: string }[];
  voices: Record<string, number[]>;
}

export async function answerSpeakers(host: Host, asked: Asked, res: http.ServerResponse): Promise<void> {
  const { speakers, ffmpeg = 'ffmpeg', scheduler } = host;
  const { request, headers } = asked;
  if (request.input.audio === undefined) throw refuse(400, `${SPEAKERS} listens: send a recording in "audio".`);
  if (!speakers) throw refuse(501, 'This build can not tell the people in a recording apart.');
  if (request.device && request.device !== STEP.device && request.provider?.allow_fallbacks !== true)
    throw refuse(422, `${SPEAKERS} only runs on the processor.`);
  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  const { signal } = left;
  const dir = await workFolder(res);
  let lease: Lease | undefined;
  try {
    const samples = await samplesOf(recordingIn(request.input), { ffmpeg, dir, signal });
    if (!samples.length) throw refuse(400, 'The recording is empty.');
    const file = path.join(dir, 'speakers.wav');
    await writeWav(file, samples);
    lease = await scheduler.acquire({
      steps: [STEP],
      type: 'label',
      model: SPEAKERS,
      allowFallbacks: false,
      caller: asked.caller,
      priority: 'default',
      signal
    });
    const { turns, voices } = await listen(speakers, file, signal);
    const items: LabelItem[] = turns.map(({ speaker, start, end }) => ({ label: speaker, start, end }));
    const planned = { runtime: STEP.runtime, device: STEP.device };
    const ranOn = { ...planned, planned, fallback_from: [], queued_ms: lease.queued_ms, slot: lease.slot };
    send(res, 200, { model: SPEAKERS, items, voices, ran_on: ranOn }, { ...headers, ...ranHeaders(ranOn) });
  } catch (error) {
    if (signal.aborted) return;
    const busy = schedulerErrorResponse(error);
    if (!busy) throw error;
    send(res, busy.status, busy.body, { ...headers, ...busy.headers });
  } finally {
    lease?.release();
  }
}

async function listen({ program, models }: SpeakersProgram, file: string, signal: AbortSignal): Promise<Heard> {
  try {
    const { stdout } = await run(program, [file, models], {
      env: quietEnv(),
      signal,
      timeout: WITHIN_MS,
      maxBuffer: MOST_OUTPUT,
      windowsHide: true
    });
    return JSON.parse(stdout) as Heard;
  } catch (error) {
    // Its last words hold the reason; the command line comes first.
    const { stderr, message } = error as { stderr?: string; message: string };
    throw refuse(502, `The recording could not be read: ${(stderr || message).trim().slice(-300)}`);
  }
}
