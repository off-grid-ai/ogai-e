import { initLlama, type ContextParams, type LlamaContext } from '@ogai/llama.rn';
import { EngineStepError, type EngineType } from '@ogai/router';
import { chatOn, inChat, keepChat, type ChatAnswer, type ChatInput, type ChatListeners, type ChatParams } from './chat';
import { deviceWord, ENGINE_CPU_REASON_PREFIX, engineFallbackSentence, landedDevice, type LlamaChip } from './chips';
import { crashesOf, guarded, type CrashCause } from './crashes';
import type { About, Ask, EngineModel, Loader, Stopper } from './engine';
import { OgaiError } from './errors';
import { startEngineLog } from './log';
import { measured, type Timed } from './measure';
import { memoryNow, settingsAfterCrash, untilBack } from './memory';
import type { ResolvedModel } from './models';
import { llamaParams, type LoadSettings } from './settings';
import { embedOn, rerankOn, type Ranked } from './texts';
import { inTime, staysOnCpu } from './time';
import { gpuLayersFor, tuned } from './tuning';

/** A model in llama.cpp. */
export class LlamaModel implements EngineModel {
  broken = false;
  /** The chat whose words it holds now. */
  session?: string;
  readonly moved?: string;

  constructor(
    private readonly role: EngineType,
    readonly context: LlamaContext,
    readonly model: ResolvedModel,
    readonly settings: LoadSettings,
    readonly device: LlamaChip,
    readonly gpuLayers: number,
    readonly lowMemory: boolean,
    readonly vision: boolean,
    readonly audio: boolean,
    moved: string | undefined
  ) {
    if (moved) this.moved = moved;
  }

  get size(): number {
    return this.settings.context ?? this.model.ctx;
  }

  about(): About {
    const { model } = this.context;
    const metadata = (model?.metadata ?? {}) as Record<string, unknown>;
    const trained = Number(metadata[`${String(metadata['general.architecture'])}.context_length`]);
    const template = metadata['tokenizer.chat_template'];
    const jinja = model?.chatTemplates?.jinja;
    return {
      ...(trained > 0 ? { trained_context: trained } : {}),
      ...(model?.nParams ? { parameters: model.nParams } : {}),
      ...(model?.nEmbd ? { embedding_size: model.nEmbd } : {}),
      engine_devices: [...(this.context.devices ?? [])],
      // `tools`: the model's chat format lists the tools. `toolCalls`: it also writes past calls. Some have only one.
      tools: !!(
        jinja?.toolUse || [jinja?.defaultCaps, jinja?.toolUseCaps].some(caps => !!caps?.tools || !!caps?.toolCalls)
      ),
      ...(typeof template === 'string' ? { chat_template: template } : {})
    };
  }

  private timed<T>(job: () => Promise<T>): Promise<Timed<T>> {
    return measured(this.device !== 'cpu', job);
  }

  chat(
    session: string | undefined,
    input: ChatInput,
    params: ChatParams,
    listeners: ChatListeners,
    stopper: Stopper
  ): Promise<Timed<ChatAnswer>> {
    return inChat(this, session, () => this.timed(() => chatOn(this, input, params, listeners, stopper)));
  }

  embed(texts: string[], stopper: Stopper): Promise<Timed<number[][]>> {
    return this.timed(() => embedOn(this, texts, stopper));
  }

  rerank(query: string, documents: string[]): Promise<Timed<Ranked[]>> {
    return this.timed(() => rerankOn(this, query, documents));
  }

  async tokenize(text: string): Promise<number[]> {
    return (await this.context.tokenize(text)).tokens;
  }

  forget(): Promise<void> {
    return this.context.clearCache(true);
  }

  keepChat(): Promise<void> {
    return keepChat(this);
  }

  /** Done when the system has the memory back. A search model is too small to wait for. */
  async release(): Promise<void> {
    const before = this.role === 'chat' ? await memoryNow() : undefined;
    await this.context.release();
    await untilBack(before);
  }
}

/** How long a chip gets to load. A driver that hangs then gives way to the next chip. The first GPU load on a phone
 *  compiles the engine's kernels: 49 s on an Adreno 735, then 3 to 7 s. */
const LOAD_LIMIT_MS: Partial<Record<LlamaChip, number>> = {
  hexagon: 30_000,
  opencl: 90_000,
  vulkan: 90_000,
  metal: 45_000
};

/** The CPU is the last chip and has no driver to hang on: a big model on slow storage gets all the time it needs. A
 *  search model is small, so one that takes this long is stuck. */
const CPU_LOAD_LIMIT_MS: Partial<Record<EngineType, number>> = { embed: 30_000 };

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isLowMemory = ({ use_mmap, no_extra_bufts }: Record<string, unknown>): boolean => !!use_mmap && !!no_extra_bufts;

/** What to blame if this load takes the app down. A search model is too small to run a phone out of memory. */
function riskOf(params: Record<string, unknown>, role: EngineType, chip: LlamaChip): CrashCause | undefined {
  if (chip === 'metal') return undefined;
  if (chip !== 'cpu') return chip;
  return role === 'chat' && !isLowMemory(params) ? 'copy' : undefined;
}

async function initInTime(params: Record<string, unknown>, role: EngineType, chip: LlamaChip): Promise<LlamaContext> {
  const limit = (Number(params.n_gpu_layers) > 0 ? LOAD_LIMIT_MS[chip] : undefined) ?? CPU_LOAD_LIMIT_MS[role];
  return guarded(String(params.model), riskOf(params, role, chip), () => {
    const loading = initLlama(params as unknown as ContextParams);
    return limit === undefined ? loading : inTime(loading, limit, context => context.release());
  });
}

/** What the loaded model takes besides text. */
async function senses(
  context: LlamaContext,
  model: ResolvedModel,
  onGpu: boolean
): Promise<{ vision: boolean; audio: boolean }> {
  const none = { vision: false, audio: false };
  if (model.mmprojPath) {
    const ready = await context.initMultimodal({ path: model.mmprojPath, use_gpu: onGpu }).catch(() => false);
    if (!ready) return none;
  }
  if (typeof context.getMultimodalSupport !== 'function') return { ...none, vision: !!model.mmprojPath };
  return context
    .getMultimodalSupport()
    .then(has => ({ vision: !!has?.vision, audio: !!has?.audio }))
    .catch(() => ({ ...none, vision: !!model.mmprojPath }));
}

/** What the engine is handed to load a model on one chip, in the memory this phone has now. */
async function paramsFor(
  { here, role, model, settings }: Omit<Ask, 'way'>,
  chip: LlamaChip
): Promise<Record<string, unknown>> {
  const { gpuDevice, hexagonArch } = here;
  const at = {
    os: here.facts.os,
    ...(gpuDevice ? { gpuDevice } : {}),
    ...(hexagonArch === undefined ? {} : { hexagonArch })
  };
  const open = role === 'chat' ? await settingsAfterCrash(model.path, settings) : settings;
  const params = llamaParams(at, role, model, chip, await tuned(model.path, open));
  if (role !== 'chat') return params;
  const asked = Number(params.n_gpu_layers);
  if (asked > 0) {
    const fit = await gpuLayersFor(asked, model.path, model.mmprojPath);
    if (fit <= 0)
      throw new EngineStepError(`There is not enough free memory to run this model on the ${deviceWord(chip)}.`);
    if (chip !== 'hexagon') params.n_gpu_layers = fit;
  }
  return params;
}

/**
 * Load the model on the chip the router planned. A load that landed elsewhere (an NPU session that did not open, a
 * GPU the engine refused for this model) fails its step before any output, so the router moves on and writes down
 * why. When the CPU is next and it already sits there, it stays: loading gigabytes again would change nothing.
 */
export const loadLlama: Loader = async (ask, index) => {
  const { here, role, model, settings, plan } = ask;
  const chip = plan.steps[index].device as LlamaChip;
  if ((await crashesOf(model.path)).some(on => on === chip))
    throw new EngineStepError(`The ${deviceWord(chip)} closed the app while loading this model before.`);
  startEngineLog();
  let context: LlamaContext;
  const params = await paramsFor(ask, chip);
  try {
    context = await initInTime(params, role, chip);
  } catch (error) {
    throw new EngineStepError(`llama.cpp did not load on ${chip}: ${say(error)}`);
  }
  const device = landedDevice(here.facts.os, context);
  const refused = !!context.gpuFallbackFrom || ENGINE_CPU_REASON_PREFIX.test(context.reasonNoGPU ?? '');
  const why =
    device === chip ? undefined : engineFallbackSentence(context.reasonNoGPU) || `The model did not load on ${chip}.`;
  if (why && !staysOnCpu(ask, index, device)) {
    await context.release().catch(() => {});
    throw new EngineStepError(why);
  }
  const onGpu = settings.projector_on_gpu ?? (device !== 'cpu' && device !== 'hexagon');
  const has = role === 'chat' ? await senses(context, model, onGpu) : { vision: false, audio: false };
  const layers = device === 'cpu' ? 0 : Number(params.n_gpu_layers);
  const engine = new LlamaModel(
    role,
    context,
    model,
    settings,
    device,
    layers,
    isLowMemory(params),
    has.vision,
    has.audio,
    refused ? why : undefined
  );
  return { engine, ...(why ? { missed: why } : {}) };
};

/**
 * Try a model on the plan's first chip, loaded exactly as a chat would load it. Nothing stays loaded. `elsewhere` gets
 * the load parameters and runs the try outside this process.
 */
export async function tryLlama<T>(
  ask: Ask,
  on: { here: (context: LlamaContext) => Promise<T> } | { elsewhere: (params: Record<string, unknown>) => Promise<T> }
): Promise<{ value: T; device: LlamaChip }> {
  const device = ask.plan.steps[0].device as LlamaChip;
  const params = await paramsFor(ask, device);
  if ('elsewhere' in on) return { value: await on.elsewhere(params), device };
  const context = await initInTime(params, 'chat', device);
  try {
    if (landedDevice(ask.here.facts.os, context) !== device)
      throw new OgaiError(engineFallbackSentence(context.reasonNoGPU) || `The model did not load on ${device}.`, 503);
    return { value: await on.here(context), device };
  } finally {
    await context.release().catch(() => {});
  }
}
