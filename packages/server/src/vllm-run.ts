// Running one planned step on vLLM and saying where it ran. vLLM speaks the OpenAI API itself, so the request goes
// through as it is, with the Hugging Face id as the model; the reply gains `ran_on` like every other engine's.
import type http from 'node:http';
import {
  VLLM_TYPES,
  type EngineFormat,
  type EngineRanOn,
  type EngineRequest,
  type EngineType,
  type RouteStep
} from '@ogai/router';
import { withWrittenCalls } from '@ogai/router';
import { relayEvents, toolsIn } from '@ogai/router/lemonade';
import { ranHeaders, send, type NotDone } from './lemonade-run.js';
import { VLLM_ROUTES, type VllmProcess } from './vllm.js';

/** A model vLLM can run: its Hugging Face repo, its format, and the GGUF Lemonade runs for the same model. */
export interface VllmTwin {
  hf: string;
  format: EngineFormat;
  /** Lemonade's id for the same model as GGUF, so one name runs on llama.cpp or vLLM, whichever fits the load. */
  gguf?: string;
}

/** Short names with both a GGUF (llama.cpp) and a safetensors (vLLM) build. */
export const VLLM_TWINS: Record<string, VllmTwin> = {
  'qwen3-0.6b': { hf: 'Qwen/Qwen3-0.6B', format: 'safetensors', gguf: 'Qwen3-0.6B-GGUF' },
  'qwen3-1.7b': { hf: 'Qwen/Qwen3-1.7B', format: 'safetensors', gguf: 'Qwen3-1.7B-GGUF' },
  'qwen3-4b': { hf: 'Qwen/Qwen3-4B', format: 'safetensors', gguf: 'Qwen3-4B-GGUF' },
  'qwen3-4b-fp8': { hf: 'Qwen/Qwen3-4B-FP8', format: 'fp8', gguf: 'Qwen3-4B-GGUF' },
  'qwen3-8b': { hf: 'Qwen/Qwen3-8B', format: 'safetensors', gguf: 'Qwen3-8B-GGUF' },
  'qwen3-8b-fp8': { hf: 'Qwen/Qwen3-8B-FP8', format: 'fp8', gguf: 'Qwen3-8B-GGUF' }
};

const HF_REPO = /^[\w.-]+\/[\w.-]+$/;

/** The format a Hugging Face repo's name says it holds. */
export function repoFormat(repo: string): EngineFormat {
  if (/awq/i.test(repo)) return 'awq';
  if (/gptq/i.test(repo)) return 'gptq';
  if (/fp8/i.test(repo)) return 'fp8';
  return 'safetensors';
}

/** The vLLM side of a requested model: a short name with a twin, or any Hugging Face repo that is not GGUF. */
export function vllmTwin(model: string, type?: EngineType): VllmTwin | undefined {
  if (type && !VLLM_TYPES.includes(type)) return undefined;
  const named =
    VLLM_TWINS[model.toLowerCase()] ??
    Object.values(VLLM_TWINS).find(twin => twin.hf.toLowerCase() === model.toLowerCase());
  if (named) return named;
  if (HF_REPO.test(model) && !/gguf/i.test(model)) return { hf: model, format: repoFormat(model) };
  return undefined;
}

export interface VllmRun {
  /** Wait for vLLM to start when it is not serving this model yet. Without it the step starts vLLM for the
   *  requests that follow and hands this one to the next engine, saying so. */
  wait?: boolean;
  /** Another step can take over: a failure is handed back, not answered. */
  canMove?: boolean;
  /** Moves made before this step, listed first in `ran_on.fallback_from`. */
  before?: EngineRanOn['fallback_from'];
}

/** The body vLLM's route takes: the request's own OpenAI input, with the Hugging Face id as the model. */
export function vllmBody(type: EngineType, model: string, request: EngineRequest): string {
  const input: Record<string, unknown> = { ...request.input, ...(request.params ?? {}) };
  delete input.type;
  return JSON.stringify({ ...input, model, ...(type === 'chat' && request.stream ? { stream: true } : {}) });
}

/**
 * Run one planned step on vLLM. With `canMove` a failure (vLLM missing, still starting, out of memory, refusing
 * the model) is handed back so the next step can answer; its reason lands in that reply's `fallback_from`.
 */
export async function runOnVllm(
  vllm: VllmProcess,
  step: RouteStep,
  type: EngineType,
  model: string,
  request: EngineRequest,
  res: http.ServerResponse,
  { wait = true, canMove = false, before = [] }: VllmRun = {}
): Promise<NotDone | undefined> {
  const fail = (status: number, message: string, kind: string): NotDone | undefined => {
    if (canMove) return { status, message, type: kind };
    send(res, status, { error: { message, type: kind }, fallback_from: before });
    return undefined;
  };
  const route = VLLM_ROUTES[type];
  if (!route) return fail(422, `vLLM does not serve ${type}.`, 'type_unsupported');
  // Still setting up (installing, downloading, loading): a request that may move runs on the next engine now, and
  // vLLM takes the requests after it once it answers.
  if (!wait && vllm.setup(model)) {
    vllm.ready(model, type).catch(() => undefined);
    // Read after starting it, so the first request names the step setup is on (installing, downloading...).
    const setup = vllm.setup(model) ?? `starting ${model}`;
    return fail(
      503,
      `vLLM is ${setup}, so this ran on the next engine; vLLM takes over once it is ready.`,
      'engine_starting'
    );
  }
  let url: string;
  try {
    url = await vllm.ready(model, type);
  } catch (error) {
    return fail(503, (error as Error).message, 'engine_unavailable');
  }
  const left = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) left.abort();
  });
  const sent = vllmBody(type, model, request);
  const offered = type === 'chat' ? toolsIn(sent) : undefined;
  let upstream: Response;
  try {
    upstream = await fetch(`${url}${route}`, {
      method: 'POST',
      signal: left.signal,
      headers: { 'content-type': 'application/json' },
      body: sent
    });
  } catch (error) {
    return fail(502, `vLLM did not answer: ${(error as Error).message}`, 'engine_unavailable');
  }
  if (!upstream.ok) {
    const said = (await upstream.json().catch(() => undefined)) as
      { error?: { message?: string } | string; message?: string } | undefined;
    const error = said?.error;
    const message =
      (typeof error === 'string' ? error : error?.message) ?? said?.message ?? `vLLM answered ${upstream.status}.`;
    if (canMove) return { status: upstream.status, message: `vLLM: ${message}`, type: 'refused' };
    send(res, upstream.status, { error: { message: `vLLM: ${message}`, type: 'refused' }, fallback_from: before });
    return undefined;
  }
  // vLLM runs only on the GPU it was installed for: no processor fallback inside it, so the planned chip is where it ran.
  const ranOn: EngineRanOn = {
    runtime: 'vllm',
    device: step.device,
    build: vllm.version ? `vllm-${vllm.version}` : 'vllm',
    planned: { runtime: 'vllm', device: step.device },
    fallback_from: [...before]
  };
  const contentType = upstream.headers.get('content-type') ?? '';
  if (upstream.body && contentType.startsWith('text/event-stream')) {
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache', ...ranHeaders(ranOn) });
    await relayEvents(upstream.body as never, res, undefined, () => Promise.resolve(ranOn), undefined, offered);
    return undefined;
  }
  const body = withWrittenCalls((await upstream.json().catch(() => ({}))) as Record<string, unknown>, offered);
  send(res, 200, { ...body, ran_on: ranOn }, ranHeaders(ranOn));
  return undefined;
}
