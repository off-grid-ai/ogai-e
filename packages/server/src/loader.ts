// Puts a model on a chip: the best one that can hold it, then the next, each move with its reason. The gateway asks
// for a load and gets back where the model landed; everything about how it got there is in here.
import os from 'node:os';
import path from 'node:path';
import type { LoadedModel, LoadProgress, LoadSettings } from '@ogai/router';
import { chatRoom, countsChats, planChats, type SettledLoad } from './chat-slots.js';
import { ask, RECIPE_ENGINE, whyNotLoaded, type LemonadeHost } from './lemonade-run.js';
import { fillIn, type LoadFacts } from './load-rules.js';
import { loadOptions } from './load-settings.js';
import { coreQuota, type CardMemory } from './machine.js';
import { copyOf, isCopy } from './speech/copies.js';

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
  /** The chips this machine can load a recipe on, best first. */
  chips: (recipe: string) => Promise<readonly string[]>;
  /** A graphics card's own memory now, or undefined when it is not known. */
  cardMemory: (chip: string) => Promise<CardMemory | undefined>;
}

type Layers = NonNullable<LoadedModel['layers']>;

/** What only the load itself knows; the rest is read from the engine whenever someone asks. */
interface Landing {
  fallback_from: LoadedModel['fallback_from'];
  speculative_off?: string;
  layers?: Layers;
  parallel_max?: number;
}

/** A row of Lemonade's health report. */
interface Resident {
  model_name: string;
  recipe: string;
  backend_url?: string;
  pinned?: boolean;
  recipe_options?: Record<string, unknown>;
}

type Failure = { status: number; body: unknown; code?: string; reason: string };

type Attempt = { failed?: Failure; layers?: Layers; parallel_max?: number };

export class ModelLoader {
  private readonly landings = new Map<string, Landing>();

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
    await this.pairWith(model, asked.speculative?.model);
    const runtime = RECIPE_ENGINE[recipe] ?? recipe;
    const landing: Landing = { fallback_from: [] };
    let settings = asked;
    let failed: Failure | undefined;
    const chips = recipe === 'llamacpp' ? await this.host.chips(recipe) : [];
    const steps = ladder(chips, device, allow_fallbacks);
    for (const [step, chip] of steps.entries()) {
      left?.throwIfAborted();
      onProgress({ phase: 'loading', ...(chip ? { device: chip } : {}) });
      let tried =
        chip && chips.length && !chips.includes(chip) ? notHere(chip) : await this.loadOn(model, settings, chip);
      if (tried.failed?.code === 'speculation_unsupported' && settings.speculative) {
        settings = { ...settings, speculative: undefined };
        landing.speculative_off = tried.failed.reason;
        onProgress({ phase: 'without_speculative', reason: tried.failed.reason });
        tried = await this.loadOn(model, settings, chip);
      }
      if (!tried.failed) {
        if (left?.aborted) await this.post('/api/v1/unload', { model_name: model.id });
        left?.throwIfAborted();
        this.landings.set(model.id, { ...landing, layers: tried.layers, parallel_max: tried.parallel_max });
        await this.keep(model.id, keep_loaded ?? false);
        return this.describe(model.id);
      }
      failed ??= tried.failed;
      if (!chip || step === steps.length - 1) break;
      const reason = tried.failed.reason;
      landing.fallback_from.push({ runtime, device: chip, reason } as LoadedModel['fallback_from'][number]);
      onProgress({ phase: 'moving', from: chip, reason });
    }
    // The first chip's reason is the one that matters: it is where the model was meant to run.
    throw Object.assign(new Error(failed?.reason ?? 'No chip here can load it.'), {
      status: failed?.status ?? 422,
      body: failed?.body
    });
  }

  /** Every model in memory. */
  async loaded(): Promise<LoadedModel[]> {
    const residents = await this.residents();
    const copied = new Set(residents.map(({ model_name }) => model_name).filter(isCopy));
    return Promise.all(
      residents
        .filter(({ model_name }) => !isCopy(model_name))
        .map(async resident => ({
          ...(await this.facts(resident)),
          ...(copied.has(copyOf(resident.model_name)) ? { copies: 2 } : {})
        }))
    );
  }

  /** The names of the models in memory. */
  async names(): Promise<string[]> {
    return (await this.residents()).map(({ model_name }) => model_name).filter(name => !isCopy(name));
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

  private async loadOn(model: LoadableModel, settings: LoadSettings, device: string | undefined): Promise<Attempt> {
    // Layers asked for on a GPU mean nothing to the CPU, which would try to place them.
    const placed = device === 'cpu' ? { ...settings, gpu_layers: 0 } : settings;
    const { settings: counted, most } = await this.counted(model, placed, device);
    const here = (model.recipe ?? 'llamacpp') === 'llamacpp' ? fillIn(counted, factsFor(model)) : counted;
    const written = this.host.lemonade().watchLog?.();
    const reply = await this.post('/api/v1/load', {
      model_name: model.id,
      ...loadOptions(model.recipe, { ...here, ...(device ? { device } : {}) }),
      save_options: true
    });
    if (reply.ok) return { layers: placedLayers(written?.() ?? ''), parallel_max: most };
    const body = (await reply.json().catch(() => ({}))) as { error?: { message?: string } | string };
    const cause = whyNotLoaded(body, written);
    const said = typeof body.error === 'string' ? body.error : body.error?.message;
    const type = 'model_load_error';
    return {
      failed: {
        status: reply.status,
        code: cause?.code,
        reason: cause?.reason ?? said ?? `The engine answered ${reply.status}.`,
        body: cause ? { error: { message: cause.reason, type, code: type, cause: cause.code } } : body
      }
    };
  }

  /** The settings with a number of chats. Counting them needs the free memory, so the model leaves it first. */
  private async counted(
    model: LoadableModel,
    settings: LoadSettings,
    device: string | undefined
  ): Promise<{ settings: SettledLoad; most?: number }> {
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
      labels: model.labels?.filter(label => label !== 'custom'),
      checkpoints
    });
  }

  private async keep(model: string, pinned: boolean): Promise<void> {
    await this.must('/internal/pin', { model_name: model, pinned });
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
      ...(recipe !== 'llamacpp' && typeof options.ctx_size === 'number' ? { context: options.ctx_size } : {})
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

function factsFor({ checkpoints = {} }: LoadableModel): LoadFacts {
  return {
    files: checkpoints,
    totalRamBytes: os.totalmem(),
    logicalCores: os.availableParallelism(),
    coreQuota: coreQuota()
  };
}

/** The chips to try, in order. One unnamed step leaves the choice to the engine. */
function ladder(chips: readonly string[], device?: string, allowFallbacks = false): (string | undefined)[] {
  if (!device) return chips.length ? [...chips] : [undefined];
  return allowFallbacks ? [device, ...chips.slice(chips.indexOf(device) + 1)] : [device];
}

/** The answer for a chip this machine can't use: the engine would only say that the model did not load. */
function notHere(chip: string): Attempt {
  const reason = `This machine can't run models on ${chip}: it has no such chip, or its driver is too old.`;
  const type = 'model_load_error';
  const code = 'gpu_unsupported';
  return {
    failed: { status: 422, code, reason, body: { error: { message: reason, type, code: type, cause: code } } }
  };
}

/** Layers on the graphics chip, from what llama-server wrote while it loaded. The last line is the model's own. */
export function placedLayers(log: string): Layers | undefined {
  const last = [...log.matchAll(/offloaded (\d+)\/(\d+) layers to GPU/g)].at(-1);
  return last && { gpu: Number(last[1]), total: Number(last[2]) };
}
