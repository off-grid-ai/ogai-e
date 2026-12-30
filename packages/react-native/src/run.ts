import { loadLlamaModelInfo } from '@ogai/llama.rn';
import {
  EngineStepError,
  missedChip,
  planRoute,
  readChipFamily,
  readEmbedInput,
  readRerankInput,
  type EngineDevice,
  type EngineRanOn,
  type EngineRequest,
  type EngineRuntime,
  type ProviderPrefs,
  type RoutePlan
} from '@ogai/router';
import { chatOn, inChat, keepChat, type ChatAnswer, type ChatInput, type ChatMessage } from './chat';
import {
  beside,
  drop,
  heldModel,
  keep,
  Stopper,
  use,
  whenIdle,
  type Loaded,
  type Prepare,
  type Wanted
} from './engine';
import { engineFailed, OgaiError } from './errors';
import { measured } from './measure';
import { ensureModel, type DownloadProgress } from './models';
import { phone, RANKING, type Phone } from './phone';
import type { LlamaRole, LoadSettings } from './settings';
import { embedOn, rerankOn, type Ranked } from './texts';

/** What to run a model on, and how to load it. Leave it out and the fastest chip that can take it is used. */
export interface Placement {
  type: EngineRequest['type'];
  /** A catalog name ('qwen3-0.6b'), an https URL to a .gguf file, or a local file path. */
  model: string;
  engine?: EngineRuntime;
  /** Pin a chip ('hexagon', 'opencl', 'metal', 'cpu'), or ask for a kind of chip ('npu', 'gpu'). 'auto' or left out: fastest. */
  device?: EngineDevice | 'npu' | 'gpu' | 'auto';
  /** The only chips it may use, first choice first. The next one takes over when a chip refuses. */
  devices?: EngineDevice[];
  /** Chips this package holds back that you compared with the CPU on this phone, for this model, and found right. */
  verified_devices?: EngineDevice[];
  provider?: ProviderPrefs;
  /** How to load the model: context, batch, threads… What you leave out is set to what measured best on the chip. */
  load?: LoadSettings;
}

/** One request, the same shape as OGAI-E's POST /v1/run. */
export interface RunRequest extends Placement {
  /**
   * chat: { messages, tools, tool_choice } (OpenAI shape; image_url parts for vision), or { prompt }.
   * embed: { input: string | string[] }. rerank: { query, documents }.
   */
  input: Record<string, unknown>;
  /** chat: max_tokens, temperature, top_p, top_k, repeat_penalty, stop, thinking, thinking_budget, mmproj… */
  params?: Record<string, unknown>;
  /**
   * chat: a name for the conversation. Going back to one it knows skips reading the whole history again. A request
   * without a name runs beside the current conversation and leaves it as it was.
   */
  session?: string;
}

export interface RunOptions {
  /** Each new piece of a chat reply as it is written. */
  onToken?: (token: string) => void;
  /** Each new piece of a model's thinking, before it answers. */
  onReasoning?: (token: string) => void;
  /** Download progress, the first time a model is used. */
  onDownload?: (progress: DownloadProgress) => void;
  /** Abort it to stop. A chat resolves with what it wrote so far and `finish_reason: 'stopped'`. */
  signal?: AbortSignal;
}

export interface Timings {
  /** Wall time of the run, load excluded. */
  ms: number;
  /** Until the first word of a chat reply. */
  first_token_ms?: number;
  prompt_tokens_per_second?: number;
  tokens_per_second?: number;
}

export interface ChatResult extends Pick<ChatAnswer, 'text' | 'reasoning' | 'tool_calls' | 'finish_reason' | 'usage'> {
  type: 'chat';
  model: string;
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

export interface RerankResult {
  type: 'rerank';
  model: string;
  /** Each text's place in `documents` and its score, best first. */
  results: Ranked[];
  timings: Timings;
  ran_on: EngineRanOn;
}

export type RunResult = ChatResult | EmbedResult | RerankResult;

/** A model in memory: what it can do and where it sits. */
export interface LoadedModel {
  type: 'chat' | 'embed' | 'rerank';
  model: string;
  path: string;
  ran_on: EngineRanOn;
  /** Tokens it holds now, and the most it was trained for. */
  context: number;
  trained_context?: number;
  parameters?: number;
  embedding_size?: number;
  /** Layers on the GPU or NPU. */
  gpu_layers: number;
  /** The engine's own names for the chips it is using ('HTP0', 'GPUOpenCL'). */
  engine_devices: string[];
  vision: boolean;
  audio: boolean;
  tools: boolean;
  chat_template?: string;
  /** The engine would not run this model on the chip asked for, and says why. */
  moved_because?: string;
  /** False when a chip failed under it. The next request loads it again. */
  ready: boolean;
}

const SUPPORTED: readonly string[] = ['chat', 'embed', 'rerank'];

function roleOf(type: string): LlamaRole {
  if (SUPPORTED.includes(type)) return type as LlamaRole;
  throw new OgaiError(`${type} is not in @ogai/react-native yet; chat, vision, embed and rerank are.`, 501);
}

const hasPart = (messages: ChatMessage[] | undefined, type: string): boolean =>
  !!messages?.some(m => Array.isArray(m.content) && m.content.some(part => part?.type === type));

/** The router's plan for this request on this phone. Exported so an app can show where a request will go. */
export async function plan(
  request: Placement
): Promise<{ plan: RoutePlan; phone: Phone; family?: { word: 'npu' | 'gpu'; device?: EngineDevice } }> {
  const here = await phone(request.verified_devices, request.model);
  const { type, model, engine, device, devices } = request;
  const asked: EngineRequest = {
    type,
    model,
    input: {},
    ...(engine ? { engine } : {}),
    ...(device && device !== 'auto' ? { device: device as EngineDevice } : {}),
    ...(request.provider || devices
      ? { provider: { ...(devices ? { prefer_devices: devices } : {}), ...request.provider } }
      : {})
  };
  const { request: routed, family } = readChipFamily(asked, here.engines);
  const routePlan = planRoute(routed, {
    model: { id: model, types: [type], files: [{ format: 'gguf', bytes: 0 }] },
    capabilities: here.engines.capabilities,
    inventory: here.engines.inventory,
    ranking: RANKING
  });
  const steps = devices ? routePlan.steps.filter(step => devices.includes(step.device)) : routePlan.steps;
  return { plan: { ...routePlan, steps }, phone: here, ...(family ? { family } : {}) };
}

/** The chips asked for that come before the plan's first and are not in it, with the phone's own reason. */
function heldBack(here: Phone, request: Placement, { steps }: RoutePlan): EngineRanOn['fallback_from'] {
  const asked: readonly string[] = request.devices ?? (request.device ? [request.device] : []);
  const before = steps.length ? asked.slice(0, asked.indexOf(steps[0].device)) : asked;
  return here.engines.unavailable
    .filter(u => before.includes(u.device) && u.types.includes(request.type))
    .map(({ runtime, device, reason }) => ({
      runtime,
      device,
      reason: ('detail' in reason && reason.detail) || `This phone has no ${device} the engine can use.`
    }));
}

/** Everything a load needs, worked out only when the model is not in memory yet. */
export const prepare =
  (request: Placement, mmproj: string | undefined, onDownload: RunOptions['onDownload']): Prepare =>
  async () => {
    const { plan: routePlan, phone: here } = await plan(request);
    const notHere = heldBack(here, request, routePlan);
    if (!routePlan.steps.length) {
      const why =
        notHere.map(chip => chip.reason).join(' ') || routePlan.rejected.map(r => r.detail ?? r.code).join('; ');
      const asked = request.devices?.join(' or ') ?? request.device;
      const where = asked ? ` on ${asked}` : '';
      throw new OgaiError(`Nothing on this phone can run ${request.type}${where}: ${why}`, 422);
    }
    const model = await ensureModel(request.model, {
      ...(mmproj ? { mmproj } : {}),
      ...(onDownload ? { onProgress: onDownload } : {})
    });
    return { here, plan: routePlan, model, settings: request.load ?? {}, heldBack: notHere };
  };

/** How the model was asked for, or undefined when the request leaves that open: then a loaded model is used as it is. */
function wayOf({ engine, device, devices, verified_devices, provider, load: settings }: Placement): string | undefined {
  const asked = [engine, device === 'auto' ? undefined : device, devices, verified_devices, provider, settings];
  return asked.some(part => part !== undefined) ? JSON.stringify(asked) : undefined;
}

const wanted = (request: Placement, mmproj: string | undefined): Wanted => {
  const way = wayOf(request);
  return {
    model: request.model.replace(/^file:\/\//, ''),
    ...(mmproj ? { mmproj } : {}),
    ...(way !== undefined ? { way } : {})
  };
};

/** The model as an app sees it. */
function describe(loaded: Loaded): LoadedModel {
  const { model } = loaded.context;
  const metadata = (model?.metadata ?? {}) as Record<string, unknown>;
  const trained = Number(metadata[`${String(metadata['general.architecture'])}.context_length`]);
  const template = metadata['tokenizer.chat_template'];
  const jinja = model?.chatTemplates?.jinja;
  return {
    type: loaded.role,
    model: loaded.model.id,
    path: loaded.model.path,
    ran_on: loaded.ranOn,
    context: loaded.settings.context ?? loaded.model.ctx,
    ...(trained > 0 ? { trained_context: trained } : {}),
    ...(model?.nParams ? { parameters: model.nParams } : {}),
    ...(model?.nEmbd ? { embedding_size: model.nEmbd } : {}),
    gpu_layers: loaded.gpuLayers,
    engine_devices: [...(loaded.context.devices ?? [])],
    vision: loaded.vision,
    audio: loaded.audio,
    // `tools`: the model's chat format lists the tools. `toolCalls`: it also writes past calls. Some have only one.
    tools: !!(
      jinja?.toolUse || [jinja?.defaultCaps, jinja?.toolUseCaps].some(caps => !!caps?.tools || !!caps?.toolCalls)
    ),
    ...(typeof template === 'string' ? { chat_template: template } : {}),
    ...(loaded.engineMoved ? { moved_because: loaded.engineMoved } : {}),
    ready: !loaded.broken
  };
}

/**
 * Put a model in memory before the first request, so that request answers at once. run() does it by itself; use this
 * to choose the moment, and to read what the model can do. The same call again keeps the model that is there.
 */
export async function load(
  request: Placement & { mmproj?: string },
  options: Pick<RunOptions, 'onDownload'> = {}
): Promise<LoadedModel> {
  const role = roleOf(request.type);
  const loaded = await keep(
    role,
    wanted(request, request.mmproj),
    prepare(request, request.mmproj, options.onDownload)
  ).catch(plainly);
  return describe(loaded);
}

/** The model in memory for this type, if there is one. */
export function loadedModel(type: Placement['type']): LoadedModel | undefined {
  const loaded = SUPPORTED.includes(type) ? heldModel(type as LlamaRole) : undefined;
  return loaded && describe(loaded);
}

/** Stop what runs on this type's model and give its memory back. */
export async function unload(type: Placement['type']): Promise<void> {
  await drop(roleOf(type));
}

/** A text as the tokens of the model in memory, or undefined when there is none. */
export async function tokenize(text: string, type: Placement['type'] = 'chat'): Promise<number[] | undefined> {
  return beside(roleOf(type), async context => (await context.tokenize(text)).tokens);
}

/** How many tokens a text is for the model in memory, or undefined when there is none. */
export async function countTokens(text: string, type: Placement['type'] = 'chat'): Promise<number | undefined> {
  return (await tokenize(text, type))?.length;
}

/** Make the loaded chat model forget what it has read. The next reply reads its whole conversation. */
export async function forgetChat(): Promise<void> {
  await beside('chat', context => context.clearCache(true));
}

/**
 * Save what the loaded model has read of its named chat. Call it when the app goes to the background: the phone may
 * close the app there, and the chat then goes on without reading its whole history again. Skipped during a reply.
 */
export async function saveChat(): Promise<void> {
  await whenIdle('chat', keepChat);
}

/** What a .gguf file says about itself: its architecture, size and chat format. The model is not loaded. */
export async function modelInfo(path: string): Promise<Record<string, unknown>> {
  return (await loadLlamaModelInfo(path)) as Record<string, unknown>;
}

function plainly(error: unknown): never {
  if (!(error instanceof EngineStepError)) throw error;
  throw new OgaiError(error.message, 503, [], engineFailed(error.message) ? 'engine_failed' : undefined);
}

const readChatInput = (input: Record<string, unknown>): ChatInput => {
  const chat = input as ChatInput;
  if (Array.isArray(chat.messages) ? chat.messages.length > 0 : typeof chat.prompt === 'string') return chat;
  throw new OgaiError('Send the conversation in "messages", or plain text in "prompt".', 400);
};

function withPictures(loaded: Loaded, request: RunRequest, chat: ChatInput): void {
  for (const [part, can, word] of [
    ['image_url', loaded.vision, 'pictures'],
    ['input_audio', loaded.audio, 'sound']
  ] as const) {
    if (can || !hasPart(chat.messages, part)) continue;
    if (!loaded.model.mmprojPath)
      throw new OgaiError(
        `${request.model} has no projector for ${word}. Pass params.mmproj, or use a vision model such as lfm2-vl-450m.`,
        400
      );
    throw new EngineStepError(`The projector for ${word} did not load on ${loaded.device}.`);
  }
}

/**
 * Run one request on this phone: chat (and vision), embed or rerank. It picks the fastest chip that can take it, falls
 * back in the open when a chip refuses before writing anything, and the reply's `ran_on` says where it ran and why it
 * moved. Requests for one model take turns.
 */
export function run(request: RunRequest & { type: 'chat' }, options?: RunOptions): Promise<ChatResult>;
export function run(request: RunRequest & { type: 'embed' }, options?: RunOptions): Promise<EmbedResult>;
export function run(request: RunRequest & { type: 'rerank' }, options?: RunOptions): Promise<RerankResult>;
export function run(request: RunRequest, options?: RunOptions): Promise<RunResult>;
export async function run(request: RunRequest, options: RunOptions = {}): Promise<RunResult> {
  const role = roleOf(request.type);
  const stopper = new Stopper();
  const { signal } = options;
  if (signal?.aborted) stopper.requested = true;
  signal?.addEventListener('abort', stopper.stop);
  const mmproj = (request.params?.mmproj ?? request.input.mmproj) as string | undefined;
  const job = JOBS[role](request, options, stopper);
  try {
    const result = await use(role, wanted(request, mmproj), prepare(request, mmproj, options.onDownload), stopper, job);
    return await sayMissed(request, result);
  } catch (error) {
    return plainly(error);
  } finally {
    signal?.removeEventListener('abort', stopper.stop);
  }
}

/** A request for "the NPU" or "the GPU" that ran elsewhere says why in fallback_from. */
async function sayMissed(request: RunRequest, result: RunResult): Promise<RunResult> {
  if (request.device !== 'npu' && request.device !== 'gpu') return result;
  const { phone: here, family } = await plan(request);
  const { runtime, device, fallback_from } = result.ran_on;
  if (!family || device === 'unknown' || fallback_from.some(f => f.device === family.device)) return result;
  const missed = missedChip(family, request.type, { runtime, device }, here.engines);
  return missed ? { ...result, ran_on: { ...result.ran_on, fallback_from: [...fallback_from, missed] } } : result;
}

type Job = (loaded: Loaded) => Promise<RunResult>;

/** Check the input at once, before a model loads for nothing; then do the work on the loaded model. */
const JOBS: Record<LlamaRole, (request: RunRequest, options: RunOptions, stopper: Stopper) => Job> = {
  chat: (request, options, stopper) => {
    const chat = readChatInput(request.input);
    return async loaded => {
      withPictures(loaded, request, chat);
      const { value, ...took } = await inChat(loaded, request.session, () =>
        measured(loaded.device !== 'cpu', () => chatOn(loaded, chat, request.params ?? {}, options, stopper))
      );
      const { prompt_tokens_per_second, tokens_per_second, first_token_ms, ...answer } = value;
      return {
        type: 'chat',
        model: loaded.model.id,
        ...answer,
        timings: {
          ms: took.ms,
          ...(first_token_ms !== undefined ? { first_token_ms } : {}),
          ...(prompt_tokens_per_second ? { prompt_tokens_per_second } : {}),
          ...(tokens_per_second ? { tokens_per_second } : {})
        },
        ran_on: ranOn(loaded, took.processorShare)
      };
    };
  },
  embed: (request, _options, stopper) => {
    const texts = readEmbedInput(request.input);
    if (!texts.ok) throw new OgaiError(texts.error, 400);
    return async loaded => {
      const { value, ms, processorShare } = await measured(loaded.device !== 'cpu', () =>
        embedOn(loaded, texts.value, stopper)
      );
      return {
        type: 'embed',
        model: loaded.model.id,
        embeddings: value,
        timings: { ms },
        ran_on: ranOn(loaded, processorShare)
      };
    };
  },
  rerank: request => {
    const asked = readRerankInput(request.input);
    if (!asked.ok) throw new OgaiError(asked.error, 400);
    const { query, documents, topN } = asked.value;
    return async loaded => {
      const { value, ms, processorShare } = await measured(loaded.device !== 'cpu', () =>
        rerankOn(loaded, query, documents)
      );
      return {
        type: 'rerank',
        model: loaded.model.id,
        results: topN ? value.slice(0, topN) : value,
        timings: { ms },
        ran_on: ranOn(loaded, processorShare)
      };
    };
  }
};

const ranOn = (loaded: Loaded, share: number | undefined): EngineRanOn => ({
  ...loaded.ranOn,
  ...(share !== undefined ? { processor_share: share } : {})
});
