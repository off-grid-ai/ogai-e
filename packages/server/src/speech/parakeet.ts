// NVIDIA's Parakeet, on sherpa-onnx's own program. It hears the parts it is given and ends, so nothing stays in memory.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import type { EngineRequest, RouteStep, Scheduler } from '@ogai/router';
import { schedulerErrorResponse } from '@ogai/router';
import { ranHeaders, send, type LemonadeRead } from '../lemonade-run.js';
import { quietEnv } from '../reports-off.js';
import { SHORT, type SpeechModel, type Wanted } from './listeners.js';
import { wavOf, type Part } from './recording.js';
import { heardIn, openRecording, readAnswer, silence, type Heard } from './transcribe.js';
import { workFolder } from './upload.js';

const run = promisify(execFile);

/** It hears every part it is given side by side, so an hour goes through four minutes at a time. */
const PARTS_AT_ONCE = 8;
const THREADS = 4;
/** A damaged file must not keep it busy for ever. */
const HEAR_WITHIN_MS = 30 * 60_000;
const STEP: RouteStep = { runtime: 'sherpa-onnx', device: 'cpu', format: 'onnx', bytes: 0 };

/** Its four files, by the program's name for each and the model list's. */
const FILES = { encoder: 'main', decoder: 'decoder', joiner: 'joiner', tokens: 'tokens' } as const;

export const isParakeet = ({ recipe, labels = [] }: SpeechModel & { labels?: string[] }): boolean =>
  recipe === 'onnxruntime' && labels.includes('transcription');

/** Where the engine folder keeps the program. */
export function parakeetProgram(engineDir: string): string | undefined {
  const name = `sherpa-onnx-offline${process.platform === 'win32' ? '.exe' : ''}`;
  const program = path.join(engineDir, 'bin', 'sherpa-onnx', 'bin', name);
  return fs.existsSync(program) ? program : undefined;
}

interface Host {
  program: string | undefined;
  ffmpeg: string | undefined;
  scheduler: Scheduler;
}

interface Run {
  model: SpeechModel;
  request: EngineRequest;
  caller: string;
  headers: Record<string, string>;
}

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

export async function answerParakeet(host: Host, asked: Run, res: http.ServerResponse): Promise<void> {
  const { request, headers } = asked;
  if (!host.program) throw refuse(501, 'This build has no engine for Parakeet models.');
  if (request.device && request.device !== STEP.device && request.provider?.allow_fallbacks !== true)
    throw refuse(422, 'Parakeet runs on the processor only.');
  const flags = Object.entries(FILES).map(([flag, name]) => {
    const file = asked.model.checkpoints?.[name];
    if (file) return `--${flag}=${file}`;
    throw refuse(400, 'Add a Parakeet model with its files: "main" (the encoder), "decoder", "joiner" and "tokens".');
  });

  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  const { signal } = left;
  const dir = await workFolder(res);
  const recording = await openRecording(request, { ffmpeg: host.ffmpeg ?? 'ffmpeg', dir, signal }, SHORT);
  const planned = { runtime: STEP.runtime, device: STEP.device };
  if (!recording.first) {
    const nowhere = { runtime: STEP.runtime, device: 'unknown', planned, fallback_from: [] };
    return send(res, 200, { ...silence(recording.wanted), silent: true, ran_on: nowhere }, headers);
  }
  let lease;
  try {
    lease = await host.scheduler.acquire({
      steps: [STEP],
      type: 'stt',
      model: asked.model.id,
      allowFallbacks: false,
      caller: asked.caller,
      priority: 'default',
      signal
    });
  } catch (error) {
    const busy = schedulerErrorResponse(error);
    if (busy) return send(res, busy.status, busy.body, { ...headers, ...busy.headers });
    if (signal.aborted) return;
    throw error;
  }
  try {
    const read = await hear(host.program, flags, dir, recording, signal);
    if (!('answer' in read)) throw refuse(502, 'refused' in read ? read.refused.message : 'No answer.');
    const ranOn = { ...planned, planned, fallback_from: [], queued_ms: lease.queued_ms, slot: lease.slot };
    send(res, 200, { ...read.answer, ran_on: ranOn }, { ...headers, ...ranHeaders(ranOn) });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    lease.release();
  }
}

async function hear(
  program: string,
  flags: string[],
  dir: string,
  {
    wanted,
    first,
    after
  }: { wanted: Wanted; first: Part | undefined; after: (part: Part) => Promise<Part | undefined> },
  signal: AbortSignal
): Promise<LemonadeRead> {
  const heard: Heard[] = [];
  for (let part = first; part;) {
    const parts: Part[] = [];
    const files: string[] = [];
    for (; part && parts.length < PARTS_AT_ONCE; part = await after(part)) {
      const file = path.join(dir, `part-${parts.length}.wav`);
      await fs.promises.writeFile(file, wavOf(part.samples));
      parts.push(part);
      files.push(file);
    }
    // Naming the kind saves it loading the model twice to find out.
    const args = [
      ...flags,
      '--model-type=nemo_transducer',
      `--num-threads=${THREADS}`,
      '--decoding-method=greedy_search'
    ];
    const { stdout } = await run(program, [...args, ...files], {
      env: quietEnv(),
      signal,
      timeout: HEAR_WITHIN_MS,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true
    });
    // One line of JSON for each file, in order. Its timings go to stderr.
    const answers = stdout.split('\n').filter(line => line.trimStart().startsWith('{'));
    if (answers.length !== parts.length)
      throw refuse(502, `Parakeet answered ${answers.length} of ${parts.length} parts of the recording.`);
    answers.forEach((line, i) => {
      const { text } = JSON.parse(line) as { text?: string };
      heard.push(heardIn(parts[i], { text }));
    });
  }
  return readAnswer(wanted, {}, heard);
}
