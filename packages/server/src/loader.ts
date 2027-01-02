// Puts a model on a chip: the best one that can hold it, then the next, each move with its reason. The gateway asks
// for a load and gets back where the model landed; everything about how it got there is in here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadFailure } from '@ogai/router';
import type { EngineType, LoadedModel, LoadProgress, LoadSettings, TogetherPlan } from '@ogai/router';
import { chatRoom, checkpointFile, countsChats, planChats, type SettledLoad } from './chat-slots.js';
import { ask, RECIPE_ENGINE, whyNotLoaded, type LemonadeHost } from './lemonade-run.js';
import { fillIn, type LoadFacts } from './load-rules.js';
import { loadOptions } from './load-settings.js';
import { expertsSpill, planHere, type ModelFiles } from './together.js';
import type { AskCard } from './devices.js';
import { coreQuota } from './machine.js';
import { INTEL_NPU, type IntelNpu, type NpuLoad } from './npu.js';
import { inOwnPack } from './own-pack.js';
import { LITERT_RECIPE } from './lemonade.js';
import { ONNX_RECIPE } from './onnx.js';
import { copyOf, isCopy, originalOf } from './speech/copies.js';
import { labelsForLemonade } from './model-labels.js';
import { LITERT_CONTEXT } from './model-context.js';

/** What the loader needs to know of a model, from Lemonade's list. */
export interface LoadableModel {
  id: string;
  recipe?: string;
  labels?: string[];
  checkpoints?: Record<string, string>;
}

export interface LoaderHost {
  /** The Lemonade running now; it is replaced when the engines restart. */
  lemonade: () => LemonadeHost;
  /** Models of one kind Lemonade holds before it frees the one used longest ago. -1 is no limit. */
  places: () => number;
  /** The chips this machine can load a recipe on, best first. */
  chips: (recipe: string, type?: EngineType) => Promise<readonly string[]>;
  /** Why this machine can't load a recipe on a chip, as its engine says, or undefined when it doesn't. */
  whyNot: (recipe: string, chip: string) => Promise<string | undefined>;
  /** Every model Lemonade has listed. */
  models: () => Promise<readonly LoadableModel[]>;
  /** A graphics card's own memory now, or undefined when it is not known. */
  cardMemory: AskCard;
  /** The Intel NPU, which has to compile a model before it can load it. */
  npu: () => IntelNpu | undefined;
}

type Layers = NonNullable<LoadedModel['layers']>;

/** What only the load itself knows; the rest is read from the engine whenever someone asks. */
interface Landing {
  fallback_from: LoadedModel['fallback_from'];
  speculative_off?: string;
  layers?: Layers;
  parallel_max?: number;
}

/** A model answering elsewhere until the Intel NPU has compiled it: what was asked, and the load that waits. */
interface NpuWait {
  asked: string;
  load: NpuLoad;
}

/** A row of Lemonade's health report. */
interface Resident {
  model_name: string;
  type?: string;
  recipe: string;
  backend_url?: string;
  pinned?: boolean;
  recipe_options?: Record<string, unknown>;
}

type Failure = { waits?: NpuLoad; status: number; body: unknown; code?: string; reason: string };

type Attempt = { failed?: Failure; layers?: Layers; parallel_max?: number };

export class ModelLoader {
  private readonly landings = new Map<string, Landing>();

  private readonly npuWaits = new Map<string, NpuWait>();

  constructor(private readonly host: LoaderHost) {}

  /**
   * Load a model the caller's way. Throws with a status and the error body when no chip could take it. A caller who
   * leaves gets no further chip tried, and the memory is given back.
   */
  async load(
    model: LoadableModel,
    { device, allow_fallbacks, keep_loaded, ...asked }: LoadSettings,
    onProgress: (progress: LoadProgress) => void = () => {},
    left?: AbortSignal
  ): Promise<LoadedModel> {
    const recipe = model.recipe ?? 'llamacpp';
    // Said before anything is touched, so a wrong setting changes nothing.
    loadOptions(model.recipe, { ...asked, device });
    const main = weightsOf(model);
    if (main && inOwnPack(main))
      throw refusal(
        refused(422, 'engine_missing', `${model.id} is an OGAI-E pack, and these engines have none that runs it.`)
          .failed
      );
    const wanted = JSON.stringify({ ...asked, device, allow_fallbacks });
    if (await this.stillWaits(model.id, wanted)) {
      await this.keep(model.id, keep_loaded ?? false);
      return this.describe(model.id);
    }
    this.npuWaits.delete(model.id);
    await this.pairWith(model, asked.speculative?.model);
    const runtime = RECIPE_ENGINE[recipe] ?? recipe;
    const landing: Landing = { fallback_from: [] };
    let settings = asked;
    let failed: Failure | undefined;
    const chips = STEPS_DOWN.has(recipe) ? await this.host.chips(recipe, speaks(model) ? 'tts' : undefined) : [];
    const steps = ladder(recipe === 'llamacpp' && writesText(model) ? withNpu(chips) : chips, device, allow_fallbacks);
    for (const [step, chip] of steps.entries()) {
      left?.throwIfAborted();
      // Most computers have no Intel NPU. Nobody asked for one here, so it is passed by without a word.
      if (chip === INTEL_NPU && device !== INTEL_NPU && (await this.npuMissing())) continue;
      onProgress({ phase: 'loading', ...(chip ? { device: chip } : {}) });
      // The other recipes list only the chips they choose by themselves; the engine service knows the rest.
      const unknown = recipe === 'llamacpp' && chip && chip !== INTEL_NPU && chips.length && !chips.includes(chip);
      let tried = unknown
        ? notHere(chip, await this.host.whyNot(recipe, chip))
        : await this.loadOn(model, settings, chip, { last: step === steps.length - 1, left });
      if (tried.failed?.code === 'speculation_unsupported' && settings.speculative) {
        settings = { ...settings, speculative: undefined };
        landing.speculative_off = tried.failed.reason;
        onProgress({ phase: 'without_speculative', reason: tried.failed.reason });
        tried = await this.loadOn(model, settings, chip, { last: step === steps.length - 1, left });
      }
      if (!tried.failed) {
        if (left?.aborted) await this.post('/api/v1/unload', { model_name: model.id });
        left?.throwIfAborted();
        this.landings.set(model.id, { ...landing, layers: tried.layers, parallel_max: tried.parallel_max });
        await this.keep(model.id, keep_loaded ?? false);
        return this.describe(model.id);
      }
      failed ??= tried.failed;
      if (tried.failed.waits) this.npuWaits.set(model.id, { asked: wanted, load: tried.failed.waits });
      if (!chip || step === steps.length - 1) break;
      const reason = tried.failed.reason;
      landing.fallback_from.push({ runtime, device: chip, reason } as LoadedModel['fallback_from'][number]);
      onProgress({ phase: 'moving', from: chip, reason });
    }
    // The first chip's reason is the one that matters: it is where the model was meant to run.
    throw refusal(failed);
  }

  /**
   * Do ahead of time what a first load would have to wait for, and return at once. That is the compile for the Intel
   * NPU, where there is one: minutes for each model. Nothing is loaded.
   */
  prepare(model: LoadableModel, { device: _, allow_fallbacks: __, keep_loaded: ___, ...settings }: LoadSettings): void {
    // Said here, as a load says it: a wrong setting is the caller's to hear.
    loadOptions(model.recipe, settings);
    if ((model.recipe ?? 'llamacpp') === 'llamacpp' && writesText(model)) this.prepareNpu(model, settings);
  }

  /** How these models load so that they all stay in memory, beside the ones kept there already. Loads nothing. */
  async planTogether(models: readonly LoadableModel[], context?: number): Promise<TogetherPlan> {
    const wanted = new Set(models.map(({ id }) => id));
    const kept = (await this.residents()).filter(({ model_name, pinned }) => pinned && !wanted.has(model_name));
    const known = new Map((await this.host.models()).map(model => [model.id, model]));
    const others = kept.flatMap(({ model_name }) => filesOf(known.get(model_name)) ?? []);
    const files = models.map(model => {
      const own = model.recipe === 'llamacpp' ? filesOf(model) : undefined;
      if (own) return own;
      throw Object.assign(new Error(`${model.id} is not a llama.cpp model on this disk, so it can't be planned.`), {
        status: 400
      });
    });
    const chip = (await this.host.chips('llamacpp')).find(one => one !== INTEL_NPU);
    return planHere(files, others, context, chip, this.host.cardMemory);
  }

  /** Every model in memory. */
  async loaded(): Promise<LoadedModel[]> {
    const residents = await this.residents();
    const here = new Set(residents.map(({ model_name }) => model_name));
    return Promise.all(
      residents
        // One model, whichever of its copies is here.
        .filter(({ model_name }) => !isCopy(model_name) || !here.has(originalOf(model_name)))
        .map(async resident => ({
          ...(await this.facts({ ...resident, model_name: originalOf(resident.model_name) })),
          ...(here.has(copyOf(resident.model_name)) ? { copies: 2 } : {})
        }))
    );
  }

  /** Whether this model is in memory the way a caller asked for it. */
  async placed(id: string): Promise<boolean> {
    return this.landings.has(id) && (await this.names()).includes(id);
  }

  /** The chips this model was tried on before the one it was last loaded on. */
  movedOff(id: string): string[] {
    return (this.landings.get(id)?.fallback_from ?? []).map(({ device }) => device);
  }

  /** The names of the models in memory. */
  async names(): Promise<string[]> {
    return [...new Set((await this.residents()).map(({ model_name }) => originalOf(model_name)))];
  }

  /** Where the engine that holds this model answers, for a call only that engine knows. */
  async engineOf(model: string): Promise<LemonadeHost> {
    const resident = (await this.residents()).find(({ model_name }) => model_name === model);
    if (!resident?.backend_url)
      throw Object.assign(new Error(`${model} is not in memory. Load it first.`), { status: 409 });
    return this.at(resident.backend_url);
  }

  private at(backendUrl: string): LemonadeHost {
    return { ...this.host.lemonade(), url: new URL(backendUrl).origin };
  }

  private async loadOn(
    model: LoadableModel,
    settings: LoadSettings,
    device: string | undefined,
    { last, left }: { last: boolean; left?: AbortSignal }
  ): Promise<Attempt> {
    // Layers asked for on a GPU mean nothing to the CPU, which would try to place them.
    const placed =
      device === 'cpu' && (model.recipe ?? 'llamacpp') === 'llamacpp' ? { ...settings, gpu_layers: 0 } : settings;
    const { settings: counted, most } = await this.counted(model, placed, device);
    const here =
      (model.recipe ?? 'llamacpp') === 'llamacpp'
        ? fillIn(counted, { ...factsFor(model), expertsSpill: await this.spills(model, counted, device) })
        : counted;
    const options = loadOptions(model.recipe, { ...here, ...(device ? { device } : {}) });
    if (device === INTEL_NPU) {
      const why = await this.npuNotReady(model, options, last, left);
      if (why) return why;
    }
    const written = this.host.lemonade().watchLog?.();
    const reply = await this.post('/api/v1/load', {
      model_name: model.id,
      ...options,
      save_options: true
    });
    if (reply.ok) {
      if (device !== INTEL_NPU && model.recipe === 'llamacpp' && writesText(model)) this.prepareNpu(model, settings);
      return { layers: placedLayers(written?.() ?? ''), parallel_max: most };
    }
    const body = (await reply.json().catch(() => ({}))) as { error?: { message?: string } | string };
    const said = typeof body.error === 'string' ? body.error : body.error?.message;
    // The engine's log has the cause; the reply does when the engine never got to write one.
    const cause = whyNotLoaded(body, written) ?? (said ? loadFailure(said) : undefined);
    const type = 'model_load_error';
    return {
      failed: {
        status: reply.status,
        code: cause?.code,
        reason: cause?.reason ?? said ?? `The engine answered ${reply.status}.`,
        body: cause
          ? { error: { message: cause.reason, type, code: type, cause: cause.code, facts: cause.facts } }
          : body
      }
    };
  }

  private async spills(model: LoadableModel, settings: SettledLoad, device: string | undefined): Promise<boolean> {
    const files = device === INTEL_NPU || device === 'cpu' ? undefined : filesOf(model);
    return files !== undefined && expertsSpill(files, settings, device, this.host.cardMemory);
  }

  /** The same load asked again while the NPU still compiles: the model stays where it is, and nothing reloads. */
  private async stillWaits(model: string, asked: string): Promise<boolean> {
    const waiting = this.npuWaits.get(model);
    const npu = this.host.npu();
    if (!npu || waiting?.asked !== asked || !(await this.names()).includes(model)) return false;
    return (await npu.notReady(waiting.load, false)) !== undefined;
  }

  private async npuMissing(): Promise<string | undefined> {
    const npu = this.host.npu();
    return npu ? npu.missing() : 'This computer has no Intel NPU.';
  }

  /** Why the Intel NPU can't take this load now. When another chip may, the compile it needs goes on meanwhile. */
  private async npuNotReady(
    model: LoadableModel,
    options: Record<string, string | number>,
    last: boolean,
    left?: AbortSignal
  ): Promise<Attempt | undefined> {
    const npu = this.host.npu();
    const main = weightsOf(model);
    if (!npu || !main) return notHere(INTEL_NPU);
    const missing = await npu.missing();
    if (missing) return refused(422, 'gpu_unsupported', missing);
    const wait = await npu.notReady({ main, options }, last, left);
    if (!wait) return undefined;
    const { failed } = refused(503, 'npu_not_compiled', wait);
    return { failed: failed && { ...failed, waits: { main, options } } };
  }

  /** Compile the model for the Intel NPU while it answers on another chip, so a later load there is quick. */
  private prepareNpu(model: LoadableModel, asked: LoadSettings): void {
    const main = weightsOf(model);
    const settings = countsChats(asked.parallel) ? { ...asked, parallel: NPU_CHATS } : (asked as SettledLoad);
    const options = loadOptions(model.recipe, { ...fillIn(settings, factsFor(model)), device: INTEL_NPU });
    // A model that can't be prepared is only slower the first time it is asked for there.
    if (main)
      void this.host
        .npu()
        ?.prepare({ main, options })
        .catch(() => undefined);
  }

  /** The settings with a number of chats. Counting them needs the free memory, so the model leaves it first. */
  private async counted(
    model: LoadableModel,
    settings: LoadSettings,
    device: string | undefined
  ): Promise<{ settings: SettledLoad; most?: number }> {
    // What the NPU compiles has one shape, so its count can't follow the free memory.
    if (device === INTEL_NPU && countsChats(settings.parallel))
      return { settings: { ...settings, parallel: NPU_CHATS } };
    if (!countsChats(settings.parallel)) return { settings: settings as SettledLoad };
    if ((await this.names()).includes(model.id)) await this.must('/api/v1/unload', { model_name: model.id });
    const { main, mmproj } = model.checkpoints ?? {};
    const files = [main, mmproj, settings.speculative?.model].filter(file => file !== undefined);
    return planChats(settings, await chatRoom(files, device, this.host.cardMemory));
  }

  /**
   * Lemonade takes a second, smaller model as one of the model's own files, not as a load setting, and a listed
   * model's files are fixed. So the model is listed again with the files this load needs. Removing it from the list
   * deletes files Lemonade downloaded, so that is only ever done to a model made of files the caller already had.
   */
  private async pairWith(model: LoadableModel, second: string | undefined): Promise<void> {
    const files = model.checkpoints ?? {};
    if (files.draft === second) return;
    const own = Object.entries(files).filter(([kind]) => kind !== 'draft');
    const callersFiles = own.length > 0 && own.every(([, file]) => path.isAbsolute(file));
    if (!callersFiles) {
      // A catalog model that comes with its own second model keeps it.
      if (!second) return;
      throw Object.assign(
        new Error(`Give ${model.id} its second model when you add it: pull it with "checkpoints": {"main", "draft"}.`),
        { status: 400 }
      );
    }
    await this.must('/api/v1/delete', { model_name: model.id });
    try {
      await this.list(model, { ...Object.fromEntries(own), ...(second ? { draft: second } : {}) });
    } catch (error) {
      // The model was there before this load was asked for, so it stays.
      await this.list(model, files);
      throw error;
    }
  }

  private async list(model: LoadableModel, checkpoints: Record<string, string>): Promise<void> {
    await this.must('/api/v1/pull', {
      model_name: `user.${model.id}`,
      recipe: model.recipe,
      labels: labelsForLemonade(
        model.recipe,
        (model.labels ?? []).filter(label => label !== 'custom')
      ),
      checkpoints
    });
  }

  private async keep(model: string, pinned: boolean): Promise<void> {
    await this.must('/internal/pin', { model_name: model, pinned });
    await this.makePlaces();
  }

  /** Lemonade counts a kept model as one of its places, and refuses the next model once all of them are kept. So each
   *  kept model gets a place of its own. */
  private async makePlaces(): Promise<void> {
    const places = this.host.places();
    if (places < 0) return;
    const kept = new Map<string | undefined, number>();
    for (const { type, pinned } of await this.residents()) if (pinned) kept.set(type, (kept.get(type) ?? 0) + 1);
    await this.must('/internal/set', { max_loaded_models: places + Math.max(0, ...kept.values()) });
  }

  private async describe(model: string): Promise<LoadedModel> {
    const resident = (await this.residents()).find(({ model_name }) => model_name === model);
    if (!resident) throw Object.assign(new Error(`${model} stopped right after it loaded.`), { status: 502 });
    return this.facts(resident);
  }

  private async residents(): Promise<Resident[]> {
    const reply = await ask(this.host.lemonade(), '/api/v1/health');
    if (!reply.ok) throw Object.assign(new Error('The engines did not answer.'), { status: 503 });
    return ((await reply.json()) as { all_models_loaded?: Resident[] }).all_models_loaded ?? [];
  }

  private async facts(resident: Resident): Promise<LoadedModel> {
    const { model_name: model, recipe, recipe_options: options = {} } = resident;
    const device = options[`${recipe}_backend`];
    return {
      model,
      runtime: RECIPE_ENGINE[recipe] ?? recipe,
      device: typeof device === 'string' ? device : 'unknown',
      keep_loaded: resident.pinned === true,
      ...(this.landings.get(model) ?? { fallback_from: [] }),
      ...(recipe === 'llamacpp' ? await this.properties(resident) : {}),
      ...(recipe !== 'llamacpp' && typeof options.ctx_size === 'number' ? { context: options.ctx_size } : {}),
      ...(recipe === 'litert' && !options.ctx_size ? { context: LITERT_CONTEXT } : {})
    };
  }

  /** What llama-server says about the model it holds. Left out when it can't answer now; the model is still loaded. */
  private async properties({ backend_url }: Resident): Promise<Partial<LoadedModel>> {
    if (!backend_url) return {};
    const reply = await ask(this.at(backend_url), '/props').catch(() => undefined);
    if (!reply?.ok) return {};
    const props = (await reply.json()) as {
      default_generation_settings?: { n_ctx?: number };
      total_slots?: number;
      modalities?: { vision?: boolean };
      media_marker?: string;
      chat_template?: string;
    };
    return {
      context: props.default_generation_settings?.n_ctx,
      parallel: props.total_slots,
      vision: props.modalities?.vision === true,
      media_marker: props.media_marker,
      chat_template: props.chat_template
    };
  }

  private post(route: string, body: unknown): Promise<Response> {
    return ask(this.host.lemonade(), route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  private async must(route: string, body: unknown): Promise<void> {
    const reply = await this.post(route, body);
    if (!reply.ok) throw Object.assign(new Error(await reply.text()), { status: reply.status });
  }
}

/** The engines whose models move to the next chip when the best one can't hold or start them. */
const STEPS_DOWN = new Set(['llamacpp', ONNX_RECIPE, LITERT_RECIPE]);

/** Search, re-ranking and voice models are small and quick to load; only a model that writes is worth preparing. */
const speaks = ({ labels = [] }: LoadableModel): boolean => labels.includes('tts');
const writesText = ({ labels = [] }: LoadableModel): boolean =>
  !labels.some(label => ['embeddings', 'reranking', 'tts'].includes(label));

/** The model's main file on this disk. */
const weightsOf = ({ checkpoints }: LoadableModel): string | undefined => onDisk(checkpoints?.main);

const onDisk = (file: string | undefined): string | undefined =>
  file === undefined || path.isAbsolute(file) ? file : checkpointFile(file);

/** Its files, when they are on this disk. */
function filesOf(model: LoadableModel | undefined): ModelFiles | undefined {
  const main = model && weightsOf(model);
  return model && main && fs.existsSync(main)
    ? { id: model.id, main, mmproj: onDisk(model.checkpoints?.mmproj) }
    : undefined;
}

function factsFor({ checkpoints = {} }: LoadableModel): LoadFacts {
  return {
    files: checkpoints,
    totalRamBytes: os.totalmem(),
    logicalCores: os.availableParallelism(),
    coreQuota: coreQuota()
  };
}

/** How many chats a model takes on the Intel NPU, where what it compiled has one shape. */
const NPU_CHATS = 1;

/** The Intel NPU goes after the graphics chips and before the processor. */
function withNpu(chips: readonly string[]): readonly string[] {
  const cpu = chips.indexOf('cpu');
  return cpu < 0 ? chips : chips.toSpliced(cpu, 0, INTEL_NPU);
}

/** The chips to try, in order. One unnamed step leaves the choice to the engine. */
function ladder(chips: readonly string[], device?: string, allowFallbacks = false): (string | undefined)[] {
  if (!device) return chips.length ? [...chips] : [undefined];
  if (!allowFallbacks) return [device];
  // Asked for by name, the NPU is tried ahead of the graphics chips.
  if (device === INTEL_NPU) return [device, ...chips.filter(chip => chip !== device)];
  return [device, ...chips.slice(chips.indexOf(device) + 1)];
}

/** The answer for a chip this machine can't use: a load there would only say that the model did not load. */
const notHere = (chip: string, why?: string): Attempt =>
  refused(422, 'gpu_unsupported', [`This computer can't run models on ${chip}.`, why].filter(Boolean).join(' '));

const refusal = (failed?: Failure): Error =>
  Object.assign(new Error(failed?.reason ?? 'No chip here can load it.'), {
    status: failed?.status ?? 422,
    body: failed?.body
  });

/** A chip left out before the engine was asked, with the reason. */
function refused(status: number, code: string, reason: string): Attempt {
  const type = 'model_load_error';
  return { failed: { status, code, reason, body: { error: { message: reason, type, code: type, cause: code } } } };
}

/** Layers on the graphics chip, from what llama-server wrote while it loaded. The last line is the model's own. */
export function placedLayers(log: string): Layers | undefined {
  const last = [...log.matchAll(/offloaded (\d+)\/(\d+) layers to GPU/g)].at(-1);
  return last && { gpu: Number(last[1]), total: Number(last[2]) };
}
