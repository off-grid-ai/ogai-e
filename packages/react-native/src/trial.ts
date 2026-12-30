import { NativeModules, Platform } from 'react-native';
import type { LlamaContext } from '@ogai/llama.rn';
import type { EngineDevice } from '@ogai/router';
import { alone } from './engine';
import { rememberCrash, type CrashCause } from './crashes';
import { OgaiError } from './errors';
import { tryLlama } from './llama';
import { prepare } from './run';
import type { LoadSettings } from './settings';

/** A possible next word and how likely the model thinks it is, out of 1. */
export interface WordScore {
  id: number;
  prob: number;
}

/** What to try, and what to read. The same request on two chips can be compared number by number. */
export interface MeasureRequest {
  model: string;
  device: EngineDevice;
  /** How to load it. Leave out what a chat leaves out, and the chip is tried exactly as a chat would use it. */
  load?: LoadSettings;
  /** A text to score the next word of: read fresh to each length in `reads` (in tokens), then `steps` words further. */
  text: string;
  reads: readonly number[];
  steps: number;
  /** The likeliest words to give back at each step. */
  top: number;
  /** What an earlier measurement read, so this one reads the same. Needed with `apart`. */
  prompts?: readonly string[];
  /** Try it in a process of its own, where a driver that crashes can't take the app down (canMeasureApart). */
  apart?: boolean;
}

export interface Measurement {
  device: EngineDevice;
  tokens_per_second: number;
  read_tokens_per_second?: number;
  scores: WordScore[][];
  /** What was read before each score. */
  prompts: string[];
}

/** A short prompt and a short reply: enough to rank chips, cheap enough to repeat. */
const SPEED = { read: 64, write: 16 };

interface ProbeModule {
  run(options: { params: string; prompts: readonly string[]; freshReads: number; top: number }): Promise<string>;
  stop(): void;
}
const probe = (): ProbeModule | undefined =>
  Platform.OS === 'android' ? (NativeModules.OgaiProbe as ProbeModule | undefined) : undefined;

/** Whether a chip can be tried without risking the app: on Android, with this package linked. */
export const canMeasureApart = (): boolean => !!probe();

const CANCELLED = 'The measurement was stopped.';
const cancelled = (): OgaiError => new OgaiError(CANCELLED, 499);

/** Settles with the job, or rejects as soon as it is stopped: a chip that hangs never answers. */
async function orStop<T>(job: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return job;
  if (signal.aborted) throw cancelled();
  let stop = (): void => {};
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(cancelled());
    signal.addEventListener('abort', stop);
  });
  return Promise.race([job, stopped]).finally(() => signal.removeEventListener('abort', stop));
}

/** Fresh at each length, then carrying on from the last: a chip can be right at one and wrong at the other. The
 *  scores are taken before any sampling, so no setting changes them. */
async function readOn(
  context: LlamaContext,
  { text, reads, steps, top }: MeasureRequest
): Promise<Pick<Measurement, 'scores' | 'prompts' | 'read_tokens_per_second'>> {
  const { tokens } = await context.tokenize(text);
  const last = reads[reads.length - 1] ?? 0;
  if (tokens.length < last + steps) throw new OgaiError(`The text is only ${tokens.length} tokens in this model.`, 400);
  const scores: WordScore[][] = [];
  const prompts: string[] = [];
  let speed: number | undefined;
  const read = async (length: number): Promise<void> => {
    const prompt = await context.detokenize(tokens.slice(0, length));
    prompts.push(prompt);
    const said = await context.completion({
      prompt,
      n_predict: 1,
      temperature: 0,
      ignore_eos: true,
      n_probs: top,
      post_sampling_probs: false
    });
    speed ??= said.timings?.prompt_per_second;
    scores.push((said.completion_probabilities?.[0]?.probs ?? []).map(({ tok_id, prob }) => ({ id: tok_id, prob })));
  };
  for (const length of reads) {
    await context.clearCache();
    await read(length);
  }
  for (let step = 1; step <= steps; step += 1) await read(last + step);
  return { scores, prompts, ...(speed ? { read_tokens_per_second: speed } : {}) };
}

async function here(context: LlamaContext, request: MeasureRequest): Promise<Omit<Measurement, 'device'>> {
  const { speedTg, nGpuLayers } = await context.bench(SPEED.read, SPEED.write, 1, 1);
  if (request.device !== 'cpu' && nGpuLayers <= 0)
    throw new OgaiError(`The model did not run on ${request.device}.`, 503);
  return { tokens_per_second: speedTg, ...(await readOn(context, request)) };
}

async function apart(
  params: Record<string, unknown>,
  request: MeasureRequest,
  signal: AbortSignal | undefined
): Promise<Omit<Measurement, 'device'>> {
  const native = probe();
  const prompts = [...(request.prompts ?? [])];
  if (!native) throw new OgaiError('This phone can only measure inside the app.', 501);
  if (!prompts.length) throw new OgaiError('To measure apart, send the "prompts" another measurement read.', 400);
  if (signal?.aborted) throw cancelled();
  const stop = (): void => native.stop();
  signal?.addEventListener('abort', stop);
  try {
    const said = JSON.parse(
      await native.run({ params: JSON.stringify(params), prompts, freshReads: request.reads.length, top: request.top })
    ) as {
      crashed?: boolean;
      error?: string;
      steps?: [number, number][][];
      tokensPerSecond: number;
      readTokensPerSecond: number;
    };
    if (said.crashed && request.device !== 'cpu')
      await rememberCrash(String(params.model), request.device as CrashCause);
    if (said.crashed) throw new OgaiError(`${request.device} crashed with this model.`, 503, [], 'chip_crashed');
    if (!said.steps) throw new OgaiError(said.error ?? 'The chip gave no answer.', 503);
    return {
      tokens_per_second: said.tokensPerSecond,
      read_tokens_per_second: said.readTokensPerSecond,
      scores: said.steps.map(step => step.map(([id, prob]) => ({ id, prob }))),
      prompts
    };
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * How fast one chip runs a chat model, and what it computes: its scores for the next words of a text, to hold against
 * the CPU's. The chat model in memory is unloaded first, and nothing stays loaded. A chip this package holds back can
 * be measured. Rejects when the chip did not run, with code 'chip_crashed' when it took its process down: this model then stays
 * off that chip (forgetCrashes).
 */
export async function measure(
  request: MeasureRequest,
  { signal }: { signal?: AbortSignal } = {}
): Promise<Measurement> {
  const { model, device, load } = request;
  const ready = prepare(
    { type: 'chat', model, devices: [device], verified_devices: [device], ...(load ? { load } : {}) },
    undefined,
    undefined
  );
  const ran = await alone(ready, ask => {
    if (ask.plan.steps[0].runtime !== 'llama.cpp') throw new OgaiError('Only .gguf models can be measured.', 501);
    return tryLlama(
      ask,
      request.apart
        ? { elsewhere: params => apart(params, request, signal) }
        : { here: context => orStop(here(context, request), signal) }
    );
  });
  return { ...ran.value, device: ran.device };
}
