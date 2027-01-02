import http from 'node:http';
import os from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  ENGINE_TYPES,
  readOcrInput,
  LEMONADE_RECIPES,
  gatewayBearerMatches,
  gatewayDocsPage,
  gatewayPlacement,
  cannotRun,
  lemonadeDevice,
  lemonadeEngines,
  whyNotOn,
  missedChip,
  planRoute,
  readChipFamily,
  readGatewayRun,
  routeGatewayRequest,
  unsizedModel,
  type EngineModel,
  type EngineDevice,
  type UnavailablePair,
  type EngineRanOn,
  type EngineRuntime,
  type EngineRequest,
  type EngineType,
  type GatewayHttpRequest,
  type RouteStep,
  type LemonadeSystemInfo,
  type PullProgress,
  createScheduler,
  schedulerErrorResponse,
  type Lease,
  type Scheduler
} from '@ogai/router';
import {
  ask,
  lemonadeInfo,
  RECIPE_ENGINE,
  runOnLemonade,
  send,
  sendLemonadeVideo,
  type LemonadeBody,
  type LemonadeHost
} from './lemonade-run.js';
import { runOnVllm, vllmTwin, type VllmTwin } from './vllm-run.js';
import type { VllmProcess } from './vllm.js';
import { MlxTwins, type MlxHere } from './mlx-twins.js';
import type { MlxChoice } from './mlx-choice.js';
import { answerKev } from './kev/answer.js';
import { KEV_RECIPE, type Kev } from './kev/kev.js';
import { labelBody } from './label.js';
import { hubCache, nvidiaChatLoad } from './chat-slots.js';
import type { AskCard } from './devices.js';
import { namesSentOrder, withoutSentOrder, withSentOrder } from './sent-order.js';
import { automaticOnnx, loadedOn, ONNX_RECIPE, OnnxChips } from './onnx.js';
import { checkpointBytes, noRoom } from './disk-room.js';
import { CrashWatch } from './crashes.js';
import { errorBody, openEvents, streamWork, type WorkError } from './events.js';
import { chipOrder, LITERT_RECIPE, type EngineFolder } from './lemonade.js';
import { ModelLoader } from './loader.js';
import { renamedReply } from './named-reply.js';
import type { IntelNpu } from './npu.js';
import { hasClip, sendClip } from './pictures/clip-files.js';
import { answerPicture, PICTURE_RECIPE } from './pictures/run.js';
import { upscale } from './pictures/upscale.js';
import { Copies, isCopy } from './speech/copies.js';
import { QWEN_LOAD } from './speech/listeners.js';
import { answerSpeakers, asksForSpeakers, type SpeakersProgram } from './speakers/run.js';
import { answerParakeet, isParakeet } from './speech/parakeet.js';
import { biggerWhisper, transcription, WRONG_SCRIPT } from './speech/transcribe.js';
import { MOST_UPLOAD_BYTES, receiveForm, workFolder } from './speech/upload.js';
import { answerVoice, wordsToSpeak } from './voice/run.js';
import { ownReaderFor, type OwnReader } from './pages/own.js';
import { answerOwnReader, pageRun } from './pages/run.js';
import { labelsForLemonade, labelsFromLemonade } from './model-labels.js';
import { PAGE_READER } from './pages/reader.js';
import { answerOnnx, refuse, type Moves, type OnnxRun } from './onnx-route.js';
import { SOUND_LABEL, SOUND_MODEL, soundAnswer, soundIn } from './sound/features.js';
import { REWRITE_LABEL, rewriteRun } from './words/rewrite.js';

/** Requests one vLLM batches together (its --max-num-seqs default is far higher; this is our queue's lane). */
const VLLM_SLOTS = 64;

/** What a request already went through when it is run again another way. */
interface Rerun {
  /** Where it was tried, and why it moved. */
  moved?: Moves;
  /** It runs on MLX now, and goes back to the model's GGUF when MLX can't. */
  onMlx?: MlxChoice;
  /** The model's own file runs, whichever copy of it is faster: OpenAI's routes run the model they name. */
  asNamed?: boolean;
}

/** A model Lemonade knows: from its catalog, pulled by hand, or shipped in the pack. */
export interface KnownModel {
  id: string;
  recipe?: string;
  labels?: string[];
  downloaded?: boolean;
  checkpoint?: string;
  /** All its files: `main`, and `mmproj` or `draft` when it has them. */
  checkpoints?: Record<string, string>;
  /** The load settings saved for it. */
  recipe_options?: Record<string, unknown>;
}

/** The labels that mark a model's type in Lemonade's list; a model with none of them is a chat model. */
const TYPE_LABELS: Partial<Record<EngineType, string[]>> = {
  embed: ['embeddings'],
  rerank: ['reranking'],
  ocr: ['ocr'],
  image: ['image'],
  video: ['video'],
  stt: ['transcription'],
  tts: ['tts', 'speech']
};
const NOT_CHAT = new Set(Object.values(TYPE_LABELS).flat());

export function modelServes(model: KnownModel, type: EngineType): boolean {
  if (model.recipe === KEV_RECIPE) return type === 'label';
  if (rewrites(model)) return type === 'chat';
  const labels = model.labels ?? [];
  const recipeTypes = model.recipe ? LEMONADE_RECIPES[model.recipe]?.types : undefined;
  if (recipeTypes && !recipeTypes.includes(type)) return false;
  // Any chat model on llama.cpp can also pick a label.
  if (type === 'chat' || (type === 'label' && model.recipe === 'llamacpp'))
    return !labels.some(label => NOT_CHAT.has(label));
  return labels.some(label => TYPE_LABELS[type]?.includes(label));
}

const hearsSound = (model: KnownModel): boolean => model.labels?.includes(SOUND_LABEL) ?? false;
const rewrites = (model: KnownModel): boolean => model.labels?.includes(REWRITE_LABEL) ?? false;
/** It takes sound, or writes a text again: never the model for a request that named none. */
const onlyByName = (model: KnownModel): boolean => hearsSound(model) || rewrites(model);

/** A small model of each type to suggest, or to pull when a request names none. */
export const SUGGESTED: Record<EngineType, string> = {
  chat: 'LFM3-1.7B-GGUF',
  embed: 'Xenova/all-MiniLM-L6-v2',
  rerank: 'Xenova/ms-marco-MiniLM-L-6-v2',
  label: 'LFM3-1.7B-GGUF',
  ocr: PAGE_READER,
  image: 'SD-Turbo-GGUF',
  video: 'Wan2.2-TI2V-5B-Turbo-Q4_K_S',
  stt: 'Whisper-Base',
  tts: 'kokoro-82m'
};

/** Short names people type, as the catalog names them. */
export const ALIASES: Record<string, string> = {
  lfm3: 'LFM3-1.7B-GGUF',
  'lfm3-vl': 'LFM3-VL-2B-GGUF',
  'qwen3-0.6b': 'Qwen3-0.6B-GGUF',
  'sd-turbo': 'SD-Turbo-GGUF',
  'wan2.2-5b': 'Wan2.2-TI2V-5B-Q4_K_S',
  'wan2.2-5b-turbo': 'Wan2.2-TI2V-5B-Turbo-Q4_K_S',
  'whisper-base': 'Whisper-Base',
  'whisper-large-v3-turbo': 'Whisper-Large-v3-Turbo',
  kokoro: 'kokoro-82m',
  minilm: 'Xenova/all-MiniLM-L6-v2'
};

/** Smaller quants the catalog doesn't list, pulled on first use like any catalog model. */
export const SMALL_PULLS: Record<string, { recipe: string; labels: string[]; checkpoints: Record<string, string> }> = {
  'Wan2.2-TI2V-5B-Q4_K_S': {
    recipe: 'sd-cpp',
    labels: ['video'],
    checkpoints: {
      main: 'QuantStack/Wan2.2-TI2V-5B-GGUF:Wan2.2-TI2V-5B-Q4_K_S.gguf',
      t5xxl: 'city96/umt5-xxl-encoder-gguf:umt5-xxl-encoder-Q4_K_S.gguf',
      vae: 'Comfy-Org/Wan-2.2:split_files/vae/wan2.2_vae.safetensors'
    }
  },
  // The same model taught to draw in 4 steps, where the one above takes 50.
  'Wan2.2-TI2V-5B-Turbo-Q4_K_S': {
    recipe: 'sd-cpp',
    labels: ['video'],
    checkpoints: {
      main: 'hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF:Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf',
      t5xxl: 'city96/umt5-xxl-encoder-gguf:umt5-xxl-encoder-Q4_K_S.gguf',
      vae: 'Comfy-Org/Wan-2.2:split_files/vae/wan2.2_vae.safetensors'
    }
  }
};

export interface GatewayOptions {
  host: LemonadeHost;
  /** vLLM, on Linux and WSL 2 with an NVIDIA or AMD GPU: the throughput engine for many requests at once. */
  vllm?: VllmProcess;
  /** Kev models, which OGAI-E runs itself. */
  kev?: Kev;
  /** The folder its engines are in, for work no loaded model does. */
  engines?: EngineFolder;
  /** Models of one kind Lemonade keeps in memory. Default 2. */
  maxLoaded?: number;
  /** Required as `Authorization: Bearer <key>` on every route but health, when set. */
  apiKey?: string;
  /** The sherpa-onnx program that hears with Parakeet models. */
  parakeet?: string;
  /** The eSpeak NG program that says how words of other languages sound. */
  espeak?: string;
  /** The program that tells the people in a recording apart. */
  speakers?: SpeakersProgram;
  /** The page readers this computer comes with. */
  pageReaders?: readonly OwnReader[];
  /** The ffmpeg that reads recordings other than 16 kHz mono WAV. Default: the one on the PATH. */
  ffmpeg?: string;
  /** What GET /health reports about the engines. */
  about: Record<string, unknown>;
  /** Largest request body accepted, in bytes. */
  maxBodyBytes?: number;
  log?: (line: string) => void;
  /** The request queue, when the server shares one; else the gateway makes its own. */
  scheduler?: Scheduler;
  /**
   * Make an engine ready before its first model runs (the MLX environment on a Mac). Resolves `true` when it set
   * something up, so Lemonade's engine report is read again.
   */
  prepare?: (recipe: string) => Promise<boolean>;
  /** MLX, on a Mac whose engines have it: a chat model that is here in both forms runs on the faster one. */
  mlx?: MlxHere;
  /** The Intel NPU, for chat models loaded there by name. */
  npu?: IntelNpu;
  /** A graphics card's own memory now, as its engine reports it. */
  cardMemory?: AskCard;
  /**
   * The voice's faster engine when the pack fetches it on first use (Kokoros on CUDA): `fetch` downloads it into the
   * pack, `restart` starts Lemonade again so it serves voices there. Until then voices run on the pack's own engine.
   */
  voiceAddon?: {
    engine: EngineRuntime;
    device: EngineDevice;
    bytes: number;
    fetch: () => Promise<void>;
    restart: () => Promise<LemonadeHost>;
  };
}

/** llama-server's own calls, answered by the engine that holds the model named in "model". */
const ENGINE_CALLS = new Set([
  ...['POST /completion', 'POST /completions', 'POST /v1/completions', 'POST /infill', 'POST /apply-template'],
  ...['POST /v1/responses', 'POST /responses', 'POST /v1/messages', 'POST /v1/messages/count_tokens'],
  ...['POST /v1/responses/input_tokens', 'POST /v1/chat/completions/input_tokens'],
  ...['POST /chat/completions/input_tokens', 'POST /v1/chat/completions/control'],
  ...['POST /tokenize', 'POST /detokenize', 'GET /props', 'GET /slots', 'GET /metrics', 'GET /ran_on'],
  ...['GET /lora-adapters', 'POST /lora-adapters']
]);

/** Whether a request is one only the model's own engine answers, for an app that passes them on. */
export const isEngineCall = (method: string, path: string): boolean =>
  ENGINE_CALLS.has(`${method} ${trimSlashes(path)}`);

const MODELS_FRESH_MS = 10_000;
/**
 * Chats one llama.cpp model runs at once (Lemonade's parallel_requests, at most 8). Each slot carries its own
 * context, so the KV cache grows with the slot count. On a Mac the GPU shares the machine's memory: 8 slots of
 * Qwen3-4B is ~13 GB of wired KV cache, which pushed a 24 GB M5 Pro into swap and cut writing to 4 tok/s. There a
 * slot per 12 GB of memory is kept (24 GB: 2, 64 GB: 5, 96 GB and up: 8); cards with their own memory keep 8.
 */
export function chatSlotsFor(platform: string, totalBytes: number): number {
  if (platform !== 'darwin') return 8;
  return Math.max(1, Math.min(8, Math.floor(totalBytes / 2 ** 30 / 12)));
}
const CHAT_SLOTS = chatSlotsFor(process.platform, os.totalmem());
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

export class Gateway {
  private info?: LemonadeSystemInfo;
  private models: KnownModel[] = [];
  private modelsAt = 0;
  private readonly pulling = new Map<string, Promise<void>>();
  /** Requests being served right now: from THROUGHPUT_FROM_CONCURRENCY on, the router ranks for throughput. */
  private inFlight = 0;

  /** One queue for the whole server: each request waits for a free slot on the chip it runs on. */
  readonly scheduler: Scheduler;

  /** Chat models already loaded with their slots. */
  private readonly sharedChat = new Set<string>();
  /** The voice add-on's download, once started; settled when its engine serves voices. */
  private voiceFetch?: Promise<void>;
  /** Lemonade restarting onto a new engine: new requests wait for it rather than reach the old one. */
  private restarting?: Promise<void>;
  /** Chats a chat lane runs at once: CHAT_SLOTS, or the slot plan of the first chat model on an NVIDIA card. */
  private chatSlots = CHAT_SLOTS;

  private readonly loader = new ModelLoader({
    lemonade: () => this.options.host,
    chips: async (recipe, type) => {
      const backends = (await this.systemInfo()).recipes?.[recipe]?.backends ?? {};
      const installed = Object.keys(backends).filter(chip => backends[chip]?.state === 'installed');
      return recipe === ONNX_RECIPE
        ? automaticOnnx(installed, type)
        : chipOrder(recipe).filter(chip => installed.includes(chip));
    },
    whyNot: async (recipe, chip) =>
      whyNotOn(chip as EngineDevice, lemonadeEngines(await this.systemInfo(), recipe).unavailable),
    places: () => this.options.maxLoaded ?? 2,
    models: () => this.knownModels(),
    cardMemory: async (chip, work) => this.options.cardMemory?.(chip, work),
    npu: () => this.options.npu
  });

  private readonly copies: Copies;

  private readonly onnx = new OnnxChips();

  private readonly twins?: MlxTwins;

  private readonly crashes = new CrashWatch(this.loader, () => this.options.host.watchLog?.());

  constructor(private readonly options: GatewayOptions) {
    this.copies = new Copies(
      () => this.options.host,
      options.maxLoaded ?? 2,
      async (chip, work) => this.options.cardMemory?.(chip, work)
    );
    if (options.mlx)
      this.twins = new MlxTwins(
        {
          models: () => this.knownModels(),
          loaded: () => this.loader.names(),
          chat: body =>
            ask(this.options.host, '/api/v1/chat/completions', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            }),
          log: line => this.log(line)
        },
        options.mlx
      );
    this.scheduler =
      options.scheduler ??
      createScheduler({
        totalRamGb: os.totalmem() / 2 ** 30,
        maxQueued: 512,
        // A llama.cpp chat model runs as many chats at once as it was loaded with slots (shareChat).
        laneFor: (step, type) =>
          step.runtime === 'vllm'
            ? {
                id: `vllm@${step.device}`,
                runtime: 'vllm',
                device: step.device,
                capacity: VLLM_SLOTS,
                types: ['chat', 'embed', 'rerank']
              }
            : type === 'chat'
              ? {
                  id: `chat:${step.runtime}@${step.device}`,
                  runtime: step.runtime,
                  device: step.device,
                  capacity: this.chatSlots,
                  types: ['chat']
                }
              : undefined
      });
  }

  /**
   * Load a llama.cpp chat model once with as many slots as it should run at once, so its lane's chats run side by
   * side. On an NVIDIA card that is the router's slot plan for this card and model (32 for a small model on a 96 GB
   * card); elsewhere CHAT_SLOTS. Runs before the first chat takes a lane, so the lane opens at that capacity.
   */
  private async shareChat(known: KnownModel, vllmTakesCrowds: boolean): Promise<void> {
    // Someone chose how this one loads: Lemonade keeps those settings and uses them each time it loads.
    if (known.recipe_options?.parallel_requests !== undefined) return;
    if (known.recipe !== 'llamacpp' || this.sharedChat.has(known.id)) return;
    this.sharedChat.add(known.id);
    // The list those settings come from can be older than the load itself.
    if (await this.loader.placed(known.id)) return;
    // A model vLLM also serves goes there once 4+ chats are in flight, so llama.cpp keeps its card memory small.
    const plan =
      this.options.about?.chip === 'cuda' && !vllmTakesCrowds ? await nvidiaChatLoad(known.checkpoint) : undefined;
    const options = plan ? { ctx_size: plan.ctx, llamacpp_args: plan.llamacppArgs } : { parallel_requests: CHAT_SLOTS };
    const loaded = await ask(this.options.host, '/api/v1/load', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_name: known.id, ...options })
    }).catch(() => undefined);
    if (!loaded?.ok) {
      this.log(`[slots] ${known.id} runs one chat at a time: ${loaded ? await loaded.text() : 'no answer'}`);
      return;
    }
    if (plan) {
      this.chatSlots = Math.max(this.chatSlots, plan.slots);
      this.log(`[slots] ${known.id}: ${plan.slots} chats at once, ${plan.ctx} tokens of shared context`);
    }
  }

  /** Load a model that is not in memory with settings its kind needs. One that will not load fails in the run itself. */
  private async loadWith(known: KnownModel, device: string, options: Record<string, unknown>): Promise<void> {
    if ((await this.loader.names()).includes(known.id)) return;
    await ask(this.options.host, '/api/v1/load', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_name: known.id, llamacpp_backend: device, ...options, save_options: true })
    }).then(
      reply => reply.arrayBuffer(),
      () => undefined
    );
  }

  /**
   * On the first voice request where the pack fetches the voice's engine on first use, start that download; this
   * reply and the next ones run on the pack's own engine until it is in, and say so first in fallback_from.
   */
  private voiceWait(type: EngineType): EngineRanOn['fallback_from'] {
    const addon = this.options.voiceAddon;
    if (type !== 'tts' || !addon) return [];
    if (!this.voiceFetch) {
      this.log(`[voice] fetching ${addon.engine} on ${addon.device} (${Math.round(addon.bytes / 1e6)} MB) for voices`);
      this.voiceFetch = addon
        .fetch()
        .then(() => this.restartWhenQuiet(addon.restart))
        .then(() => {
          this.options.voiceAddon = undefined;
          this.log(`[voice] ${addon.engine} on ${addon.device} now speaks`);
        })
        .catch((error: Error) => {
          this.options.voiceAddon = undefined;
          this.log(`[voice] could not fetch ${addon.engine}: ${error.message}; voices stay on the pack's engine`);
        });
    }
    return [
      {
        runtime: addon.engine,
        device: addon.device,
        reason: `Fetching ${addon.engine} for ${addon.device} (${(addon.bytes / 1e9).toFixed(1)} GB, once); this voice ran on the pack's own engine meanwhile.`
      }
    ];
  }

  /** Restart Lemonade once nothing is running; requests that arrive meanwhile wait and then go to the new one. */
  private restartWhenQuiet(restart: () => Promise<LemonadeHost>): Promise<void> {
    const done = (async () => {
      while (this.inFlight > 0) await new Promise(resolve => setTimeout(resolve, 250));
      this.options.host = await restart();
      this.modelsAt = 0;
      // The new Lemonade has new engines installed: read its engine report again.
      this.info = undefined;
      this.onnx.forget();
      // A fresh Lemonade has nothing loaded: chat models get their slots again on their next chat.
      this.sharedChat.clear();
      await this.copies.free();
    })();
    this.restarting = done.finally(() => (this.restarting = undefined));
    return done;
  }

  /** Whether a request is running or waiting for its turn. */
  get busy(): boolean {
    return this.inFlight > 0;
  }

  /** Let the requests already running finish, and refuse new ones. */
  async drain(): Promise<void> {
    await this.scheduler.drain();
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  /** Every model there is: Lemonade's, and the ones OGAI-E runs itself. */
  async knownModels(fresh = false): Promise<KnownModel[]> {
    return [...(await this.lemonadeModels(fresh)), ...(this.options.kev?.list() ?? [])];
  }

  /** Lemonade's full model list (catalog, pulled and bundled), re-read every few seconds. */
  private async lemonadeModels(fresh: boolean): Promise<KnownModel[]> {
    if (!fresh && Date.now() - this.modelsAt < MODELS_FRESH_MS && this.models.length) return this.models;
    const res = await ask(this.options.host, '/api/v1/models?show_all=true');
    if (res.ok) {
      const { data = [] } = (await res.json()) as { data?: KnownModel[] };
      this.models = data
        .filter(model => !isCopy(model.id))
        .map(model => (model.labels ? { ...model, labels: labelsFromLemonade(model.labels) } : model));
      this.modelsAt = Date.now();
    }
    return this.models;
  }

  private async systemInfo(): Promise<LemonadeSystemInfo> {
    this.info ??= await lemonadeInfo(this.options.host);
    if (!this.info) throw Object.assign(new Error('Lemonade did not report what it can run.'), { status: 503 });
    return this.info;
  }

  /** Get an engine ready before it runs its first model; the next request reads Lemonade's engine report afresh. */
  private async prepare(recipe: string): Promise<void> {
    if (await this.options.prepare?.(recipe)) this.info = undefined;
  }

  /** Rejects with 507 when the model's files (their real size on the Hub) will not fit on the model cache's disk. */
  private async roomFor(model: string, extra: Record<string, unknown>): Promise<void> {
    const known = (await this.knownModels()).find(m => m.id === model || `user.${m.id}` === model);
    const checkpoint = typeof extra.checkpoint === 'string' ? extra.checkpoint : known?.checkpoint;
    if (!checkpoint) return;
    const why = noRoom(
      model.replace(/^user\./, ''),
      await checkpointBytes(checkpoint),
      hubCache(),
      'Free some space, or set HF_HOME to a folder on a bigger disk.'
    );
    if (why) throw Object.assign(new Error(`Not pulling it: ${why}`), { status: 507 });
  }

  /** Pull a model through Lemonade, once at a time per model; later callers wait for the same download. */
  pull(model: string, extra: Record<string, unknown> = {}): Promise<void> {
    const running = this.pulling.get(model);
    if (running) return running;
    const started = Date.now();
    const job = this.roomFor(model, extra)
      .then(() => {
        this.log(`Pulling ${model}...`);
        const labels = Array.isArray(extra.labels) && { labels: labelsForLemonade(extra.recipe, extra.labels) };
        return ask(this.options.host, '/api/v1/pull', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model_name: model, ...extra, ...labels })
        });
      })
      .then(async res => {
        const text = await res.text();
        if (!res.ok) throw Object.assign(new Error(`Could not pull ${model}: ${text}`), { status: res.status });
        this.log(`Pulled ${model} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
        this.modelsAt = 0;
      })
      .finally(() => this.pulling.delete(model));
    this.pulling.set(model, job);
    return job;
  }

  /** The model a request runs: the one named (or its alias), else a model of that type already here. */
  private async resolveModel(
    type: EngineType,
    asked: string
  ): Promise<{ model: KnownModel } | { status: number; body: unknown }> {
    const id = ALIASES[asked.toLowerCase()] ?? asked;
    // Lemonade lists a model pulled as "user.<name>" under <name>, so either one finds it.
    const named = (m: KnownModel): boolean => m.id === id || `user.${m.id}` === id;
    let models = await this.knownModels();
    let found = id ? models.find(named) : models.find(m => m.downloaded && modelServes(m, type) && !onlyByName(m));
    if (id && !found) {
      models = await this.knownModels(true);
      found = models.find(named);
    }
    const small = SMALL_PULLS[id];
    if (!found && small) {
      await this.pull(`user.${id}`, small);
      found = (await this.knownModels(true)).find(named);
    }
    if (!found) {
      const suggested = SUGGESTED[type];
      return {
        status: id ? 404 : 409,
        body: {
          error: {
            message: id
              ? `No model called ${id}. Pull one with POST /v1/models/pull {"model": "...", "checkpoint": "<repo>:<file>", "recipe": "..."}, or pick one from GET /v1/models?all=true.`
              : `You have no ${type} model yet. Send "model": "${suggested}" and it downloads on first use.`,
            type: id ? 'model_not_found' : 'model_not_installed'
          },
          suggested_model: suggested
        }
      };
    }
    if (found.downloaded === false) await this.pull(found.id);
    return { model: found };
  }

  handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    this.handle(req, res).catch((error: WorkError) => {
      this.log(`[error] ${req.method} ${req.url}: ${error.message}`);
      send(res, error.status ?? 500, errorBody(error), CORS);
    });
  };

  private async readBody(req: http.IncomingMessage): Promise<Buffer> {
    const max = this.options.maxBodyBytes ?? 256 * 1024 * 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) throw Object.assign(new Error(`Request body over ${max} bytes.`), { status: 413 });
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  /** A form with a file in it, which waits on the disk until its request is over. */
  private async receive(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: 'transcriptions' | 'run'
  ): Promise<EngineRequest> {
    this.inFlight++;
    try {
      const type = req.headers['content-type'] ?? '';
      const { fields, file } = await receiveForm(req, type, await workFolder(res), MOST_UPLOAD_BYTES);
      const body = route === 'run' ? fields.request : JSON.stringify(fields);
      const wire = { method: 'POST', path: `/v1/${route}`, headers: {}, body: body ?? '', bytes: new Uint8Array() };
      const read = readGatewayRun(route, wire);
      if (!read.ok) throw Object.assign(new Error(read.error), { status: 400 });
      return { ...read.value, input: { ...read.value.input, ...(file ? { audio: file } : {}) } };
    } finally {
      this.inFlight--;
    }
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const asked = trimSlashes(url.pathname);
    // llama-server's short name for the chat route: the same chat, answered the same way.
    const path = asked === '/chat/completions' ? '/v1/chat/completions' : asked;
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    if ((path === '/' || path === '/health') && method === 'GET') {
      send(res, 200, { status: 'ok', ...this.options.about }, CORS);
      return;
    }
    // How to use it, open like the health check: the page holds no key and nothing of the person's.
    if (path === '/docs' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...CORS });
      res.end(gatewayDocsPage(`http://${req.headers.host}/v1`));
      return;
    }
    if (this.options.apiKey && !gatewayBearerMatches(req.headers.authorization, this.options.apiKey)) {
      send(
        res,
        401,
        { error: { message: 'Send your key as "Authorization: Bearer <key>".', type: 'unauthorized' } },
        CORS
      );
      return;
    }
    if (path === '/v1/queue' && method === 'GET') {
      send(res, 200, this.scheduler.snapshot(), CORS);
      return;
    }
    if (path === '/v1/models' && method === 'GET') return this.listModels(res, url.searchParams.get('all') === 'true');
    if (path === '/v1/models/pull' && method === 'POST') return this.pullRoute(req, res);
    if (path === '/v1/models/load' && method === 'POST') return this.loadRoute(req, res);
    if (path === '/v1/models/prepare' && method === 'POST') return this.prepareRoute(req, res);
    if (path === '/v1/models/copy' && method === 'POST') return this.copyRoute(req, res);
    if (path === '/v1/models/plan' && method === 'POST') return this.planRoute(req, res);
    if (path === '/v1/models/loaded' && method === 'GET') {
      const kev = this.options.kev?.loaded();
      return send(res, 200, { object: 'list', data: [...(await this.loader.loaded()), ...(kev ? [kev] : [])] }, CORS);
    }
    if (path === '/v1/models/unload' && method === 'POST') return this.unloadRoute(req, res);
    if (path === '/v1/events' && method === 'GET') return this.eventsRoute(res);
    if (isEngineCall(method, path)) return this.engineCall(url, req, res);
    if (path === '/v1/images/upscale' && method === 'POST') return this.upscaleRoute(req, res);
    const clip = /^\/v1\/(?:run\/)?videos\/([^/]+)(\/content)?$/.exec(path);
    if (clip && method === 'GET') {
      const id = clip[1] ?? '';
      if (clip[2] && sendClip(id, res, CORS)) return;
      if (clip[2]) return sendLemonadeVideo(this.options.host, id, res);
      if (hasClip(id)) {
        const url = `http://${req.headers.host}/v1/videos/${id}/content`;
        return send(res, 200, { id, object: 'video', status: 'completed', url }, CORS);
      }
      const job = await ask(this.options.host, `/api/v1/videos/${encodeURIComponent(id)}`);
      send(res, job.status, await job.json().catch(() => ({})), CORS);
      return;
    }
    // /v1/videos is OpenAI's video route: the same as /v1/run with "type": "video".
    const route = path === '/v1/videos' && method === 'POST' ? 'videos' : routeGatewayRequest(method, path);
    if (
      route === 'not-found' ||
      route === 'method-not-allowed' ||
      route === 'preflight' ||
      route === 'health' ||
      route === 'docs' ||
      route === 'models'
    ) {
      send(
        res,
        route === 'method-not-allowed' ? 405 : 404,
        { error: { message: `No ${method} ${path}.`, type: 'invalid_request_error' } },
        CORS
      );
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : (v ?? '')])
    );
    const multipart = /^multipart\//i.test(headers['content-type'] ?? '');
    // Callers share each priority fairly: by key when there is one, else by address.
    const caller = req.headers.authorization ?? req.socket.remoteAddress ?? 'local';
    if (multipart && (route === 'transcriptions' || route === 'run')) {
      const upload = await this.receive(req, res, route);
      await this.run(upload, res, undefined, `http://${req.headers.host}`, caller);
      return;
    }
    const bytes = await this.readBody(req);
    const text = multipart ? '' : bytes.toString('utf8');
    const body = route === 'run' ? plainInput(text) : text;
    const wire: GatewayHttpRequest = { method, path, headers, body, bytes };
    const read =
      route === 'videos'
        ? readGatewayRun('run', {
            ...wire,
            body: JSON.stringify({ type: 'video', model: jsonField(wire.body, 'model'), input: safeJson(wire.body) })
          })
        : readGatewayRun(route, wire);
    if (!read.ok) {
      send(res, 400, { error: { message: read.error, type: 'invalid_request_error' } }, CORS);
      return;
    }
    await this.run(
      read.value,
      res,
      multipart ? { body: bytes, contentType: headers['content-type'] ?? '' } : undefined,
      `http://${req.headers.host}`,
      caller,
      { asNamed: route !== 'run' }
    );
  }

  private async upscaleRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const input = safeJson((await this.readBody(req)).toString('utf8'));
    const { engines } = this.options;
    if (!engines) throw Object.assign(new Error('The picture engine is not installed.'), { status: 501 });
    const left = new AbortController();
    res.once('close', () => left.abort());
    const caller = req.headers.authorization ?? req.socket.remoteAddress ?? 'local';
    send(res, 200, await upscale(engines, this.scheduler, input, caller, left.signal), CORS);
  }

  private async listModels(res: http.ServerResponse, all: boolean): Promise<void> {
    const models = await this.knownModels(true);
    const data = models
      .filter(m => all || m.downloaded !== false)
      .map(m => ({
        id: m.id,
        object: 'model',
        owned_by: 'ogai-e',
        recipe: m.recipe,
        types: ENGINE_TYPES.filter(type => modelServes(m, type)),
        type: ENGINE_TYPES.find(type => modelServes(m, type)),
        downloaded: m.downloaded !== false
      }));
    send(res, 200, { object: 'list', data }, CORS);
  }

  private async pullRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { model: asked, stream, names, ...given } = safeJson((await this.readBody(req)).toString('utf8'));
    const model = typeof asked === 'string' ? (ALIASES[asked.toLowerCase()] ?? asked) : '';
    // A small quant's name is enough: where its files are is known here. A caller's own file wins.
    const extra = given.checkpoint || given.checkpoints ? given : { ...SMALL_PULLS[model], ...given };
    if (!model) throw Object.assign(new Error('Name the model to pull in "model".'), { status: 400 });
    const left = new AbortController();
    res.once('close', () => left.abort());
    await this.answer(res, stream, async send => {
      const twin = vllmTwin(model);
      if (this.options.vllm && twin && (extra.engine === 'vllm' || (!twin.gguf && !extra.checkpoint))) {
        await this.options.vllm.pull(twin.hf);
        return { status: 'ok', model: twin.hf, engine: 'vllm' };
      }
      if (extra.recipe === KEV_RECIPE) {
        const { kev } = this.options;
        if (!kev) throw Object.assign(new Error('Kev models do not run on this computer.'), { status: 501 });
        const id = model.replace(/^user\./, '');
        let told = 0;
        const tell = (done: number, total: number): void => {
          // A step for every 200th of it is plenty for a bar.
          if (done < total && done - told < total / 200) return;
          told = done;
          send({ progress: { phase: 'downloading', done, total } satisfies PullProgress });
        };
        await kev.add(id, extra.checkpoints, tell, left.signal);
        return { status: 'ok', model: id };
      }
      // A model registered from a checkpoint must carry Lemonade's "user." prefix; it is still found by its bare name.
      if (typeof extra.recipe === 'string') await this.prepare(extra.recipe);
      const name = (extra.checkpoint || extra.checkpoints) && !model.startsWith('user.') ? `user.${model}` : model;
      await this.pull(name, extra);
      const id = name.replace(/^user\./, '');
      if (Array.isArray(names)) this.twins?.alsoCalled(id, names.map(String));
      return { status: 'ok', model: id };
    });
  }

  /** Answer with the result of `work`: at once when it is done, or as events while it runs for a caller who streams. */
  private async answer(
    res: http.ServerResponse,
    stream: unknown,
    work: (send: (event: object) => void) => Promise<object>
  ): Promise<void> {
    if (stream === true) return streamWork(res, CORS, work);
    send(res, 200, await work(() => {}), CORS);
  }

  /** The model called `asked`: its alias, its name, or its name with Lemonade's "user." in front. */
  private async named(asked: unknown): Promise<KnownModel> {
    const id = typeof asked === 'string' ? (ALIASES[asked.toLowerCase()] ?? asked) : '';
    if (!id) throw Object.assign(new Error('Name the model in "model".'), { status: 400 });
    const known = (await this.knownModels(true)).find(m => m.id === id || `user.${m.id}` === id);
    if (!known) throw Object.assign(new Error(`No model called ${id}.`), { status: 404 });
    return known;
  }

  /** Get a model that is here already ready for its first load with these settings. The work goes on after the reply. */
  private async prepareRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { model, ...settings } = safeJson((await this.readBody(req)).toString('utf8'));
    const known = await this.named(model);
    if (known.recipe !== KEV_RECIPE && known.downloaded !== false) this.loader.prepare(known, settings);
    send(res, 202, { status: 'ok', model: known.id }, CORS);
  }

  /** Which copy of a chat model `/v1/run` would run, without running it. */
  private async copyRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { model, time } = safeJson((await this.readBody(req)).toString('utf8'));
    const known = await this.named(model);
    const pair = await this.twins?.choice(known.id);
    if (time === true && pair?.gguf === known.id) void this.twins?.replied(known.id);
    const runs = (pair && this.twinToRun(known, pair)) ?? known.id;
    send(res, 200, { model: runs, ...(pair ? { gguf: pair.gguf, mlx: pair.mlx } : {}) }, CORS);
  }

  /** Load a model now, the way the caller wants it. The settings stay with the model, so it reloads the same way. */
  private async loadRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { model, stream, ...settings } = safeJson((await this.readBody(req)).toString('utf8'));
    const known = await this.named(model);
    const left = new AbortController();
    res.once('close', () => left.abort());
    if (known.recipe === KEV_RECIPE) {
      return this.answer(res, stream, async () => ({ loaded: await this.options.kev?.load(known.id, settings) }));
    }
    await this.answer(res, stream, async send => {
      if (known.downloaded === false) await this.pull(known.id);
      if (known.recipe) await this.prepare(known.recipe);
      const loaded = await this.crashes.whileMoving([known.id], () =>
        this.loader.load(
          known,
          settings,
          progress => {
            if (progress.phase !== 'loading') this.log(`[load] ${known.id}: ${progress.reason}`);
            send({ progress });
          },
          left.signal
        )
      );
      this.crashes.loaded(known.id);
      this.modelsAt = 0;
      // A lane as wide as the model was opened, so chats wait here only when the engine has no room for them.
      if (loaded.runtime === 'llama.cpp') this.chatSlots = Math.max(this.chatSlots, loaded.parallel ?? 1);
      return { loaded };
    });
  }

  /** How several models load so that they all stay in memory. Nothing loads. */
  private async planRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { models, context } = safeJson((await this.readBody(req)).toString('utf8'));
    if (!Array.isArray(models)) throw Object.assign(new Error('Name the models in "models".'), { status: 400 });
    if (context !== undefined && (typeof context !== 'number' || !Number.isInteger(context) || context < 1))
      throw Object.assign(new Error('"context" must be a whole number, 1 or more.'), { status: 400 });
    const known = await Promise.all(models.map(model => this.named(model)));
    send(res, 200, await this.loader.planTogether(known, context), CORS);
  }

  /** Tell the caller, for as long as they listen, about every model that stops on its own. */
  private eventsRoute(res: http.ServerResponse): void {
    const events = openEvents(res, CORS);
    const stopListening = this.crashes.listen(stopped => {
      this.log(`[stopped] ${stopped.model}: ${stopped.reason}`);
      events.send({ stopped });
    });
    res.once('close', () => {
      stopListening();
      events.end();
    });
  }

  /** A call only the model's own engine knows, such as one on a raw prompt, passed to it as it is. */
  private async engineCall(url: URL, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const raw = (await this.readBody(req)).toString('utf8');
    const { model = url.searchParams.get('model'), ...fields } = safeJson(raw);
    // A list, such as the adapters to use, has no room for a name: the address carries it.
    const body = raw.trimStart().startsWith('[') ? raw : JSON.stringify(fields);
    url.searchParams.delete('model');
    const known = await this.named(model);
    const engine = await this.loader.engineOf(known.id);
    const left = new AbortController();
    res.once('close', () => left.abort());
    const writes = req.method === 'POST';
    const itsName = writes ? await nameInEngine(engine) : undefined;
    const reply = await ask(engine, `${url.pathname}${url.search}`, {
      method: req.method,
      ...(writes ? { headers: { 'content-type': 'application/json' }, body } : {}),
      signal: left.signal
    });
    // Passed on as it comes: a completion can be a stream.
    res.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') ?? 'application/json', ...CORS });
    if (!reply.body) {
      res.end();
      return;
    }
    const said = Readable.fromWeb(reply.body);
    await (itsName ? pipeline(said, renamedReply(itsName, known.id), res) : pipeline(said, res)).catch(() =>
      res.destroy()
    );
  }

  /** Give a model's memory back, or every model's when none is named. It loads again on its next request. */
  private async unloadRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const asked = safeJson((await this.readBody(req)).toString('utf8')).model;
    const known = asked === undefined ? undefined : await this.named(asked);
    if (!known || known.recipe === KEV_RECIPE) await this.options.kev?.unload(known?.id);
    if (known?.recipe === KEV_RECIPE) return send(res, 200, { status: 'ok', model: known.id }, CORS);
    const leaving = known ? [known.id] : await this.loader.names();
    const reply = await this.crashes.whileMoving(leaving, async () => {
      const freed = await ask(this.options.host, '/api/v1/unload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(known ? { model_name: known.id } : {})
      });
      if (freed.ok || freed.status === 404) await this.copies.free(known?.id);
      return freed;
    });
    // 404 is a model that was not loaded: its memory is already free.
    if (!reply.ok && reply.status !== 404) {
      send(res, reply.status, await reply.json().catch(() => ({})), CORS);
      return;
    }
    this.onnx.forget(known?.id);
    if (known) this.sharedChat.delete(known.id);
    else {
      this.sharedChat.clear();
      await this.options.vllm?.stop();
    }
    send(res, 200, { status: 'ok', ...(known ? { model: known.id } : {}) }, CORS);
  }

  /** Plan the request with the router on Lemonade's own probe, then run it, falling back step by step. */
  private async run(
    request: EngineRequest,
    res: http.ServerResponse,
    raw: LemonadeBody | undefined,
    origin: string,
    caller: string,
    how: Rerun = {}
  ): Promise<void> {
    if (this.restarting) await this.restarting.catch(() => undefined);
    const busy = this.inFlight;
    this.inFlight++;
    try {
      if (namesSentOrder(request)) {
        request = withoutSentOrder(request);
        raw = undefined;
      }
      await this.runCounted(request, res, raw, origin, caller, busy, how);
    } finally {
      this.inFlight--;
    }
  }

  private async runCounted(
    request: EngineRequest,
    res: http.ServerResponse,
    raw: LemonadeBody | undefined,
    origin: string,
    caller: string,
    busy: number,
    { moved = [], onMlx, asNamed }: Rerun = {}
  ): Promise<void> {
    const { type } = request;
    if (type === 'ocr') return this.readPage(request, res, caller, busy);
    if (asksForSpeakers(request)) {
      const { speakers, ffmpeg } = this.options;
      return answerSpeakers({ speakers, ffmpeg, scheduler: this.scheduler }, { request, caller, headers: CORS }, res);
    }
    // A model with a Hugging Face build (safetensors, AWQ, GPTQ, FP8) can also run on vLLM. A Hugging Face id
    // Lemonade already serves (an ONNX embedder, say) stays Lemonade's.
    const vllm = this.options.vllm;
    const asked = vllm ? vllmTwin(request.model, type) : undefined;
    // A Hugging Face repo named as it is runs on vLLM; its GGUF twin joins the plan only when it is already here, so
    // the request never waits on a download for an engine it did not ask for. A short name pulls the GGUF as before.
    const namedRepo = asked !== undefined && request.model.includes('/');
    const twinHere =
      asked?.gguf !== undefined && (await this.knownModels()).some(m => m.id === asked.gguf && m.downloaded !== false);
    const lookup = asked?.gguf && (!namedRepo || twinHere) ? asked.gguf : namedRepo ? undefined : request.model;
    const resolved = lookup !== undefined ? await this.resolveModel(type, lookup) : { status: 404, body: {} };
    const found: KnownModel | undefined = 'model' in resolved ? resolved.model : undefined;
    const twin: VllmTwin | undefined = asked && (asked.gguf || !found) ? asked : undefined;
    if (!found && !twin) {
      const refused = resolved as { status: number; body: unknown };
      send(res, refused.status, refused.body, CORS);
      return;
    }
    // Only vLLM has this model: a stand-in record so the shared code below has an id to name.
    const known: KnownModel = found ?? { id: twin!.hf };
    if (type === 'label' && known.recipe === KEV_RECIPE && this.options.kev)
      return answerKev(this.options.kev, this.scheduler, { model: known.id, request, caller, headers: CORS }, res);
    if (type === 'stt' && isParakeet(known)) {
      const { parakeet: program, ffmpeg } = this.options;
      return answerParakeet(
        { program, ffmpeg, scheduler: this.scheduler },
        { model: known, request, caller, headers: CORS },
        res
      );
    }
    if (type === 'embed' && hearsSound(known)) return this.hearSound(request, known, { res, caller, busy });
    if (type === 'chat' && rewrites(known)) return this.rewrite(request, known, { res, caller, busy });
    if (type === 'embed' && request.input.audio !== undefined)
      throw refuse(400, `${known.id} reads words. A model that takes sound is ${SOUND_MODEL}.`);
    const pair = type === 'chat' && !onMlx && !asNamed ? await this.twins?.choice(known.id) : undefined;
    const runs = pair && !request.engine && !moved.length ? this.twinToRun(known, pair) : undefined;
    if (runs)
      return this.runCounted({ ...request, model: runs }, res, undefined, origin, caller, busy, {
        onMlx: runs === pair?.mlx ? pair : undefined
      });
    /** MLX could not run it: llama.cpp runs the same model's GGUF. */
    const backToGguf = (tried: Moves): Promise<void> =>
      this.runCounted({ ...request, model: onMlx!.gguf }, res, undefined, origin, caller, busy, {
        // The engine that failed by its own name: MLX runs inside Lemonade.
        moved: tried.map(one => ({ ...one, runtime: 'mlx' }))
      });
    const mayGoBack = onMlx !== undefined && request.provider?.allow_fallbacks !== false;
    try {
      if (known.recipe) await this.prepare(known.recipe);
    } catch (error) {
      if (!mayGoBack) throw error;
      return backToGguf([{ runtime: 'mlx', device: 'metal', reason: (error as Error).message }]);
    }
    const onnx = known.recipe === ONNX_RECIPE;
    const reported = await this.systemInfo();
    const info = onnx ? this.onnx.offered(reported, request) : reported;
    const picture = (type === 'image' || type === 'video') && known.recipe === PICTURE_RECIPE;
    // A picture's chip is named each time it loads, so it may move to any chip, not only Lemonade's default. Whisper goes
    // to another chip only when the request names it: a busy graphics chip is not a reason to use the processor.
    const anyChip = picture || (known.recipe === 'whispercpp' && request.device !== undefined);
    const engines = lemonadeEngines(anyChip ? { ...info, config: undefined } : info, known.recipe);
    // "npu" or "gpu" asks for this machine's chip of that kind, and says why when the work runs elsewhere.
    const { request: read, family } = readChipFamily(request, engines);
    request = read;
    const unkept = (first: RouteStep): Moves => {
      if (!family) return unkeptWishes(request, known, first);
      const missed = missedChip(family, type, first, engines);
      return missed ? [missed] : [];
    };
    const format = (known.recipe && LEMONADE_RECIPES[known.recipe]?.format) || 'gguf';
    const files: EngineModel['files'][number][] = found ? [...unsizedModel(type, known.id, format).files] : [];
    const capabilities = [...engines.capabilities];
    const unavailable: UnavailablePair[] = [...engines.unavailable];
    if (vllm && twin) {
      const offer = await vllm.engines();
      if (offer.capability) capabilities.push(offer.capability);
      unavailable.push(...offer.unavailable);
      files.push({ format: twin.format, bytes: 0 });
    }
    const demoted = onnx
      ? this.onnx.demoted(known.id)
      : known.recipe === LITERT_RECIPE
        ? this.leftBy(known.id, info)
        : [];
    const host = {
      ...engines,
      capabilities,
      model: { id: known.id, types: [type], files },
      concurrency: busy,
      demoted
    };
    let plan = planRoute({ ...request, model: known.id }, host);
    // A pin with allow_fallbacks: true may move: plan again without it, and say where it was asked to run.
    if (!plan.steps.length && (request.engine || request.device) && request.provider?.allow_fallbacks === true) {
      plan = planRoute({ ...request, model: known.id, engine: undefined, device: undefined }, host);
    }
    if (!plan.steps.length && mayGoBack)
      return backToGguf([{ runtime: 'mlx', device: 'metal', reason: 'MLX can not run this request here.' }]);
    if (!plan.steps.length) {
      send(
        res,
        422,
        {
          error: { message: cannotRun(request, plan, unavailable), type: 'no_route' },
          rejected: plan.rejected,
          unavailable
        },
        CORS
      );
      return;
    }
    const pinned = Boolean(request.engine || request.device) && request.provider?.allow_fallbacks !== true;
    const allowFallbacks = !pinned && request.provider?.allow_fallbacks !== false;
    // A client that leaves gives up its place in the queue, and whatever runs for it stops.
    const left = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) left.abort();
    });
    if (picture && found) {
      const first = [...unkept(plan.steps[0])];
      const steps = allowFallbacks ? plan.steps : plan.steps.slice(0, 1);
      const { host: lemonade, engines } = this.options;
      const host = { lemonade, scheduler: this.scheduler, crashes: this.crashes, engines };
      const run = {
        model: found,
        request,
        steps,
        pinned,
        caller,
        before: first,
        left: left.signal,
        headers: CORS,
        origin
      };
      await answerPicture(host, run, res);
      return;
    }
    const words = type === 'tts' && found ? wordsToSpeak(request) : undefined;
    if (words !== undefined && found) {
      const steps = allowFallbacks ? plan.steps : plan.steps.slice(0, 1);
      const before = [...unkept(plan.steps[0]), ...this.voiceWait(type)];
      const { host: lemonade, espeak } = this.options;
      const loadOn = (device: string): Promise<boolean> => this.loadOn(found, device);
      const run = { model: found, request, steps, pinned, caller, before, left: left.signal, headers: CORS };
      const engineOf = (model: string): Promise<LemonadeHost> => this.loader.engineOf(model);
      const chipOf = (model: string): Promise<string | undefined> => loadedOn(lemonade, model);
      const host = { lemonade, scheduler: this.scheduler, espeak, loadOn, loadedOn: chipOf, engineOf };
      return answerVoice(host, run, words, res);
    }
    const heard =
      type === 'stt' && found
        ? await transcription(known, request, {
            ffmpeg: this.options.ffmpeg,
            dir: await workFolder(res),
            signal: left.signal
          })
        : undefined;
    if (heard && 'silent' in heard) {
      const { runtime, device } = plan.steps[0];
      const nowhere = { runtime, device: 'unknown', planned: { runtime, device }, fallback_from: [] };
      send(res, 200, { ...heard.silent, silent: true, ran_on: nowhere }, CORS);
      return;
    }
    const whole = raw && known.id === request.model ? raw : undefined;
    const body = !found || heard ? '' : (whole ?? lemonadeBody(type, known.id, request));
    if (typeof body === 'string' && found && !heard) {
      send(res, 400, { error: { message: body, type: 'invalid_request_error' } }, CORS);
      return;
    }
    const chat = type === 'chat' && known.recipe === 'llamacpp' && typeof body !== 'string';
    const toSend = chat ? withSentOrder(body, request) : body;
    if (type === 'chat' && found) await this.shareChat(known, Boolean(vllm && twin));
    if (heard && known.recipe === 'llamacpp') await this.loadWith(known, plan.steps[0].device, QWEN_LOAD);
    const before = [...moved, ...unkept(plan.steps[0]), ...this.voiceWait(type)];
    let remaining = allowFallbacks ? plan.steps : plan.steps.slice(0, 1);
    /** The copy that answers when the first one asked did not. */
    let other: string | undefined;
    while (remaining.length) {
      let lease: Lease;
      try {
        lease = await this.scheduler.acquire({
          steps: remaining,
          type,
          model: known.id,
          allowFallbacks,
          caller,
          priority: type === 'chat' ? 'interactive' : 'default',
          signal: left.signal
        });
      } catch (error) {
        const busy = schedulerErrorResponse(error);
        if (busy) send(res, busy.status, busy.body, { ...CORS, ...busy.headers });
        else if (!left.signal.aborted) throw error;
        return;
      }
      const { step } = lease;
      before.push(...lease.moved);
      const last = remaining.length === 1;
      let failed: Awaited<ReturnType<typeof runOnLemonade>>;
      // A later step loads the model on its own chip, which a copy on the first chip has no part in.
      const place = heard && step === plan.steps[0] ? await this.copies.place(known, step.device, other) : undefined;
      if (place && isCopy(place.model)) this.crashes.loaded(known.id);
      const spare = place && !other ? await this.copies.other(known, step.device, place.model) : undefined;
      try {
        const sent = heard ? await heard.body(place?.model ?? known.id) : toSend;
        failed =
          step.runtime === 'vllm' && vllm && twin
            ? await runOnVllm(vllm, step, type, twin.hf, request, res, {
                // While vLLM sets up (the first install alone takes minutes), the next engine answers and says so;
                // vLLM takes the requests after it once it answers. Only vLLM's own step, the last one left or a
                // pin with no fallbacks, waits for it.
                wait: last,
                canMove: !last,
                before
              })
            : !found || typeof sent === 'string'
              ? { status: 502, message: `${known.id} has no ${step.runtime} build here`, type: 'engine_unavailable' }
              : (await this.placed(known, step.device, step === plan.steps[0], request))
                ? await runOnLemonade(this.options.host, step, type, place?.model ?? known.id, sent, res, {
                    recipe: known.recipe,
                    pinned,
                    canMove: !last || spare !== undefined || mayGoBack,
                    before,
                    queue: { queued_ms: lease.queued_ms, slot: lease.slot, lane: lease.lane.id },
                    videoLink: id => `${origin}/v1/videos/${id}/content`
                  })
                : { status: 502, message: `could not load ${known.id} on ${step.device}`, type: 'engine_unavailable' };
      } finally {
        place?.done();
        lease.release();
      }
      if (!failed) {
        if (pair?.gguf === known.id && !request.engine && res.statusCode < 400) void this.twins?.replied(known.id);
        return;
      }
      const bigger = failed.type === WRONG_SCRIPT ? biggerWhisper(known, await this.knownModels()) : undefined;
      if (bigger) return this.runCounted({ ...request, model: bigger.id }, res, undefined, origin, caller, busy);
      if (failed.type === WRONG_SCRIPT) remaining = [];
      else if (place && spare) {
        this.log(`[copy] ${place.model}: ${failed.message}`);
        this.copies.failed(place.model, step.device);
        other = spare;
        continue;
      }
      this.log(`[fallback] ${type} ${known.id} on ${step.device}: ${failed.message}`);
      before.push({ runtime: step.runtime, device: step.device, reason: failed.message });
      remaining = remaining.filter((_, i) => i !== lease.stepIndex);
      if (!remaining.length && mayGoBack) return backToGguf(before);
      if (!remaining.length) {
        send(
          res,
          failed.status,
          {
            error: failed.code
              ? { message: failed.message, type: 'model_load_error', code: 'model_load_error', cause: failed.code }
              : { message: failed.message, type: failed.type },
            fallback_from: before
          },
          CORS
        );
        return;
      }
    }
  }

  /** The chips a model moved off when it was loaded, by the router's names: a chat stays where the model is. */
  private leftBy(model: string, info: LemonadeSystemInfo): { runtime: 'lemonade'; device: EngineDevice }[] {
    const onMac = /mac/i.test(info['OS Version'] ?? '');
    return this.loader.movedOff(model).flatMap(chip => {
      const device = lemonadeDevice(chip, onMac);
      return device ? [{ runtime: 'lemonade' as const, device }] : [];
    });
  }

  /** The other copy of a chat model that is here twice, when that is the one to run. */
  private twinToRun(known: KnownModel, { gguf, mlx, use, failed }: MlxChoice): string | undefined {
    if (failed) return known.id === mlx ? gguf : undefined;
    // Asked for by name, MLX is set up for it. On its own it is used only once it is ready.
    if (known.id === mlx) return mlx;
    return use === 'mlx' && this.options.mlx?.ready() ? mlx : undefined;
  }

  /** Read a page with the computer's own reader, or with the model that was asked for. */
  private async readPage(
    request: EngineRequest,
    res: http.ServerResponse,
    caller: string,
    busy: number
  ): Promise<void> {
    const { type, model } = request;
    const read = readOcrInput(request.input);
    if (!read.ok) throw Object.assign(new Error(read.error), { status: 400 });
    const asked = read.value;
    const left = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) left.abort();
    });
    const run = { asked, left: left.signal, headers: CORS };
    const pin = Boolean(request.engine || request.device);
    // A chip or an engine is only ever named for a model: the computer's own reader takes neither.
    const own = pin ? undefined : ownReaderFor(this.options.pageReaders ?? [], model, asked.words);
    const move = own && (await answerOwnReader(own, { ...run, res, named: Boolean(model) }));
    if (own && !move) return;

    const resolved = await this.resolveModel(type, model || PAGE_READER);
    if (!('model' in resolved)) return send(res, resolved.status, resolved.body, CORS);
    const known = resolved.model;
    await this.onOrtServer(request, known, pageRun(known.id, asked), { res, caller, busy, left: left.signal, move });
  }

  /** What a sound is like, as numbers. */
  private async hearSound(
    request: EngineRequest,
    known: KnownModel,
    { res, caller, busy }: { res: http.ServerResponse; caller: string; busy: number }
  ): Promise<void> {
    if (request.input.audio === undefined)
      throw refuse(400, `${known.id} listens: send a recording as base64 in "audio".`);
    // It is small, and listens all day: a graphics chip would stay awake for it.
    if (request.device && request.device !== 'cpu' && !request.provider?.allow_fallbacks)
      throw refuse(422, `${known.id} only runs on the processor.`);
    const left = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) left.abort();
    });
    const { samples, route } = await soundIn(request.input, { ffmpeg: this.options.ffmpeg, res, signal: left.signal });
    const run = { route, body: samples, answer: soundAnswer(known.id) };
    await this.onOrtServer({ ...request, device: 'cpu' }, known, run, { res, caller, busy, left: left.signal });
  }

  /** The last message, written again. Its numbers are made for the processor, where a sentence takes a moment. */
  private async rewrite(
    request: EngineRequest,
    known: KnownModel,
    { res, caller, busy }: { res: http.ServerResponse; caller: string; busy: number }
  ): Promise<void> {
    if (request.device && request.device !== 'cpu' && !request.provider?.allow_fallbacks)
      throw refuse(422, `${known.id} only runs on the processor.`);
    const run = rewriteRun(known.id, request.input, request.stream === true);
    const left = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) left.abort();
    });
    await this.onOrtServer({ ...request, device: 'cpu' }, known, run, { res, caller, busy, left: left.signal });
  }

  /** A route of ort-server's own, on the best chip for the model, else on the next. */
  private async onOrtServer<Said>(
    request: EngineRequest,
    known: KnownModel,
    run: Pick<OnnxRun<Said>, 'route' | 'body' | 'answer'>,
    how: { res: http.ServerResponse; caller: string; busy: number; left: AbortSignal; move?: Moves[number] }
  ): Promise<void> {
    const { type, provider } = request;
    const { res, move } = how;
    const pin = Boolean(request.engine || request.device);
    if (known.recipe) await this.prepare(known.recipe);
    const engines = lemonadeEngines(this.onnx.offered(await this.systemInfo(), request), known.recipe);
    const host = {
      ...engines,
      model: { id: known.id, types: [type], files: unsizedModel(type, known.id, 'onnx').files },
      concurrency: how.busy,
      demoted: this.onnx.demoted(known.id)
    };
    const mayMove = provider?.allow_fallbacks ?? !pin;
    let plan = planRoute({ ...request, model: known.id }, host);
    if (!plan.steps.length && pin && mayMove)
      plan = planRoute({ ...request, model: known.id, engine: undefined, device: undefined }, host);
    if (!plan.steps.length) {
      const error = { message: cannotRun(request, plan, engines.unavailable), type: 'no_route' };
      return send(res, 422, { error, rejected: plan.rejected, unavailable: engines.unavailable }, CORS);
    }
    const before = [...(move ? [move] : []), ...unkeptWishes(request, known, plan.steps[0])];
    const steps = mayMove ? plan.steps : plan.steps.slice(0, 1);
    await answerOnnx(
      {
        lemonade: this.options.host,
        scheduler: this.scheduler,
        placed: device => this.placed(known, device, device === steps[0].device, request),
        engineOf: id => this.loader.engineOf(id)
      },
      {
        ...run,
        type,
        model: known.id,
        steps,
        pinned: pin && !mayMove,
        caller: how.caller,
        before,
        left: how.left,
        headers: CORS
      },
      res
    );
  }

  /** The model is where this step runs it. The engine service loads one for its first step by itself. */
  private async placed(known: KnownModel, device: string, first: boolean, request: EngineRequest): Promise<boolean> {
    const loadOn = (): Promise<boolean> => this.loadOn(known, device);
    if (known.recipe === ONNX_RECIPE) return this.onnx.ready(this.options.host, known.id, device, request, loadOn);
    return first || loadOn();
  }

  /** A later step runs the same model on another chip: load it there first. */
  private async loadOn(known: KnownModel, device: string): Promise<boolean> {
    const loaded = await ask(this.options.host, '/api/v1/load', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_name: known.id, [`${known.recipe}_backend`]: device })
    }).catch(() => undefined);
    return Boolean(loaded?.ok);
  }
}

/** A preference or allowed pin this machine can't keep, named first in fallback_from with the reason. */
function unkeptWishes(request: EngineRequest, known: KnownModel, first: RouteStep): EngineRanOn['fallback_from'] {
  const runtime = (known.recipe && RECIPE_ENGINE[known.recipe]) || first.runtime;
  const place = gatewayPlacement(request, { runtime, device: first.device });
  return place.ok ? [...place.moved] : [];
}

/** What llama-server calls its model in its replies: the whole path of its file, unless it was given another name. */
async function nameInEngine(engine: LemonadeHost): Promise<string | undefined> {
  const reply = await ask(engine, '/props').catch(() => undefined);
  if (!reply?.ok) return undefined;
  const { model_alias, model_path } = (await reply.json()) as { model_alias?: string; model_path?: string };
  return model_alias || model_path;
}

/** A path without its trailing slashes; the root stays "/". */
function trimSlashes(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === '/') end--;
  return path.slice(0, end);
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The field a plain-string "input" fills for each type, so {"type":"embed","input":"some text"} just works. */
const PLAIN_INPUT: Partial<Record<EngineType, string>> = {
  embed: 'input',
  tts: 'text',
  image: 'prompt',
  video: 'prompt'
};

/** A /v1/run body whose "input" is a string, with that string put where its type looks for it. */
export function plainInput(text: string): string {
  const body = safeJson(text);
  if (typeof body.input !== 'string') return text;
  if (body.type === 'chat')
    return JSON.stringify({ ...body, input: { messages: [{ role: 'user', content: body.input }] } });
  const field = PLAIN_INPUT[body.type as EngineType];
  return field ? JSON.stringify({ ...body, input: { [field]: body.input } }) : text;
}

function jsonField(text: string, field: string): unknown {
  return safeJson(text)[field];
}

/** The body Lemonade's route for this type takes, built from the request's input. A string is a refusal. */
export function lemonadeBody(type: EngineType, model: string, request: EngineRequest): LemonadeBody | string {
  const input = { ...request.input };
  delete input.type;
  if (type === 'tts' && typeof input.text === 'string' && input.input === undefined) input.input = input.text;
  return type === 'label'
    ? labelBody(model, input)
    : {
        body: JSON.stringify({ ...input, model, ...(type === 'chat' && request.stream ? { stream: true } : {}) }),
        contentType: 'application/json'
      };
}

export function listen(gateway: Gateway, port: number, hostname: string): Promise<http.Server> {
  const server = http.createServer(gateway.handler);
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostname, () => resolve(server));
  });
}
