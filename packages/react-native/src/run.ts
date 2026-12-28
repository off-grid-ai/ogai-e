import {
  EngineRouteError,
  EngineStepError,
  missedChip,
  planRoute,
  readChipFamily,
  readEmbedInput,
  runRoute,
  type EngineDevice,
  type EngineRanOn,
  type EngineRequest,
  type EngineRuntime,
  type ProviderPrefs,
  type RoutePlan
} from '@ogai/router';
import { measured, onDevice, type LlamaDevice } from './engine';
import { ensureModel, type DownloadProgress, type ResolvedModel } from './models';
import { phone, RANKING, type Phone } from './phone';

/** One request, the same shape as OGAI-E's POST /v1/run. */
export interface RunRequest {
  type: EngineRequest['type'];
  /** A catalog name ('qwen3-0.6b'), an https URL to a .gguf file, or a local file path. */
  model: string;
  engine?: EngineRuntime;
  /** Pin a chip ('hexagon', 'opencl', 'metal', 'cpu'), or ask for a kind of chip ('npu', 'gpu'). 'auto' or left out: fastest. */
  device?: EngineDevice | 'npu' | 'gpu' | 'auto';
  provider?: ProviderPrefs;
  /** chat: { messages } (OpenAI shape; image_url parts for vision). embed: { input: string | string[] }. */
  input: Record<string, unknown>;
  /** chat: max_tokens, temperature, top_p, stop, mmproj (path or URL for a vision projector). */
  params?: Record<string, unknown>;
}

export interface RunOptions {
  /** Each new piece of a chat reply as it is written. */
  onToken?: (token: string) => void;
  /** Download progress, the first time a model is used. */
  onDownload?: (progress: DownloadProgress) => void;
}

export interface Timings {
  /** Wall time of the run, load excluded. */
  ms: number;
  prompt_tokens_per_second?: number;
  tokens_per_second?: number;
}

export interface ChatResult {
  type: 'chat';
  model: string;
  text: string;
  reasoning?: string;
  usage: { prompt_tokens: number; completion_tokens: number };
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface EmbedResult {
  type: 'embed';
  model: string;
  embeddings: number[][];
  timings: Timings;
  ran_on: EngineRanOn;
}

export type RunResult = ChatResult | EmbedResult;

/** A request this phone can't run, with the reason and everything the router tried. */
export class OgaiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly tried: EngineRanOn['fallback_from'] = []
  ) {
    super(message);
    this.name = 'OgaiError';
  }
}

const SUPPORTED = ['chat', 'embed'] as const;
type Supported = (typeof SUPPORTED)[number];

function hasPictures(messages: unknown): boolean {
  return (
    Array.isArray(messages) &&
    messages.some(
      m =>
        Array.isArray((m as { content?: unknown }).content) &&
        (m as { content: { type?: string }[] }).content.some(part => part?.type === 'image_url')
    )
  );
}

/** The router's plan for this request on this phone. Exported so an app can show where a request will go. */
export async function plan(
  request: RunRequest
): Promise<{ plan: RoutePlan; phone: Phone; family?: { word: 'npu' | 'gpu'; device?: EngineDevice } }> {
  const here = await phone();
  const { device, ...rest } = request;
  const asked: EngineRequest = { ...rest, ...(device && device !== 'auto' ? { device: device as EngineDevice } : {}) };
  const { request: routed, family } = readChipFamily(asked, here.engines);
  const routePlan = planRoute(routed, {
    model: { id: request.model, types: [request.type], files: [{ format: 'gguf', bytes: 0 }] },
    capabilities: here.engines.capabilities,
    inventory: here.engines.inventory,
    ranking: RANKING
  });
  return { plan: routePlan, phone: here, ...(family ? { family } : {}) };
}

/** Why a pinned chip is not in the plan, from the phone's own words. */
function pinnedAway(here: Phone, request: RunRequest): string | undefined {
  const pair = here.engines.unavailable.find(u => u.device === request.device && u.types.includes(request.type));
  return pair && 'detail' in pair.reason ? pair.reason.detail : undefined;
}

/**
 * Run one request on this phone: chat (and vision), or embed. It picks the fastest chip that can take it, falls back
 * in the open when a chip refuses before writing anything, and the reply's `ran_on` says where it ran and why it moved.
 */
export async function run(request: RunRequest, options: RunOptions = {}): Promise<RunResult> {
  if (!(SUPPORTED as readonly string[]).includes(request.type)) {
    throw new OgaiError(`${request.type} is not in @ogai/react-native yet; chat, vision and embed are.`, 501);
  }
  const type = request.type as Supported;
  const { plan: routePlan, phone: here, family } = await plan(request);
  if (!routePlan.steps.length) {
    const why = pinnedAway(here, request) ?? routePlan.rejected.map(r => r.detail ?? r.code).join('; ');
    const where = request.device ? ` on ${request.device}` : '';
    throw new OgaiError(`Nothing on this phone can run ${type}${where}: ${why}`, 422);
  }

  const vision = type === 'chat' && hasPictures(request.input.messages);
  const mmproj = (request.params?.mmproj ?? request.input.mmproj) as string | undefined;
  const model = await ensureModel(request.model, {
    ...(mmproj ? { mmproj } : {}),
    ...(options.onDownload ? { onProgress: options.onDownload } : {})
  });
  if (vision && !model.mmprojPath) {
    throw new OgaiError(
      `${request.model} has no vision projector. Pass params.mmproj, or use a vision model such as lfm2-vl-450m.`,
      400
    );
  }

  const embedInput = type === 'embed' ? readEmbedInput(request.input) : undefined;
  if (embedInput && !embedInput.ok) throw new OgaiError(embedInput.error, 400);

  try {
    const { value, meta } = await runRoute(routePlan, async step => {
      const device = step.device as LlamaDevice;
      if (type === 'embed') return embedOn(here, model, device, embedInput && embedInput.ok ? embedInput.value : []);
      return chatOn(here, model, device, request, vision, options.onToken);
    });
    const tried = meta.fallback_from.map(t => ({ runtime: t.engine, device: t.device, reason: t.reason }));
    const missed = family
      ? missedChip(family, type, { runtime: meta.engine, device: meta.device }, here.engines)
      : undefined;
    const first = routePlan.steps[0];
    const ran_on: EngineRanOn = {
      runtime: meta.engine,
      device: meta.device,
      planned: { runtime: first.runtime, device: first.device },
      fallback_from: [...tried, ...(missed ? [missed] : [])],
      ...(value.processorShare !== undefined ? { processor_share: value.processorShare } : {})
    };
    return { ...value.result, ran_on };
  } catch (error) {
    if (error instanceof EngineRouteError) {
      const tried = error.tried.map(t => ({ runtime: t.engine, device: t.device, reason: t.reason }));
      throw new OgaiError(
        `Every chip refused this ${type}: ${tried.map(t => t.device + ': ' + t.reason).join('; ')}`,
        503,
        tried
      );
    }
    throw error;
  }
}

type StepOut<T> = { result: Omit<T, 'ran_on'>; processorShare?: number };

async function chatOn(
  here: Phone,
  model: ResolvedModel,
  device: LlamaDevice,
  request: RunRequest,
  vision: boolean,
  onToken?: (token: string) => void
): Promise<StepOut<ChatResult>> {
  const entry = await onDevice(here, 'chat', model, device);
  if (vision && !entry.vision) throw new EngineStepError(`The vision projector did not load on ${device}.`);
  const p = request.params ?? {};
  let wrote = false;
  const { value, ms, processorShare } = await measured(async () => {
    try {
      return await entry.context.completion(
        {
          messages: request.input.messages as never,
          jinja: true,
          n_predict: typeof p.max_tokens === 'number' ? p.max_tokens : 512,
          ...(typeof p.temperature === 'number' ? { temperature: p.temperature } : {}),
          ...(typeof p.top_p === 'number' ? { top_p: p.top_p } : {}),
          ...(Array.isArray(p.stop) ? { stop: p.stop as string[] } : {}),
          enable_thinking: p.thinking === true,
          reasoning_format: 'auto'
        },
        data => {
          if (data.token) {
            wrote = true;
            onToken?.(data.token);
          }
        }
      );
    } catch (error) {
      // Before the first word the next chip can still answer; after it, a second voice would be a silent mix-up.
      throw new EngineStepError(error instanceof Error ? error.message : String(error), wrote);
    }
  });
  const t = value.timings;
  return {
    result: {
      type: 'chat',
      model: model.id,
      text: (value.content ?? value.text ?? '').trim(),
      ...(value.reasoning_content ? { reasoning: value.reasoning_content } : {}),
      usage: { prompt_tokens: value.tokens_evaluated ?? 0, completion_tokens: value.tokens_predicted ?? 0 },
      timings: {
        ms,
        ...(t?.prompt_per_second ? { prompt_tokens_per_second: t.prompt_per_second } : {}),
        ...(t?.predicted_per_second ? { tokens_per_second: t.predicted_per_second } : {})
      }
    },
    ...(processorShare !== undefined ? { processorShare } : {})
  };
}

async function embedOn(
  here: Phone,
  model: ResolvedModel,
  device: LlamaDevice,
  texts: string[]
): Promise<StepOut<EmbedResult>> {
  const entry = await onDevice(here, 'embed', model, device);
  const { value, ms, processorShare } = await measured(async () => {
    const out: number[][] = [];
    for (const text of texts) {
      try {
        out.push((await entry.context.embedding(text)).embedding);
      } catch (error) {
        throw new EngineStepError(error instanceof Error ? error.message : String(error), out.length > 0);
      }
    }
    return out;
  });
  return {
    result: { type: 'embed', model: model.id, embeddings: value, timings: { ms } },
    ...(processorShare !== undefined ? { processorShare } : {})
  };
}
