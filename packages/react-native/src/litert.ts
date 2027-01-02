import { NativeEventEmitter, NativeModules } from 'react-native';
import {
  EngineStepError,
  offeredTools,
  saysTooLong,
  sentCalls,
  ToolRequestReader,
  type EngineDevice,
  type Tools
} from '@ogai/router';
import type { ChatAnswer, ChatInput, ChatListeners, ChatParams, FinishReason, ToolCall } from './chat';
import type { About, EngineModel, Loader, Stopper } from './engine';
import { OgaiError } from './errors';
import { liteRtNpuSocOf, type LiteRtNpu } from './litertNpu';
import { measured, type Timed } from './measure';
import { inTime, staysOnCpu, TIMED_OUT } from './time';
import { showsTools, toolsAsWords } from './toolTurns';
import { goesOnFrom, readConversation, replayable, type Turn } from './turns';

/**
 * LiteRT-LM (android/…/litert, ios/litert) and, on iPhone, MLX behind the same native module: one engine, the
 * conversation it holds and the reply it writes.
 */
interface NativeLiteRt {
  loadModel(
    path: string,
    backend: Backend,
    vision: boolean,
    audio: boolean,
    context: number
  ): Promise<{ backend: Backend; maxNumTokens: number; vision: boolean; audio: boolean }>;
  resetConversation(
    system: string,
    temperature: number,
    topK: number,
    topP: number,
    toolsJson: string,
    historyJson: string,
    repeatPenalty: number
  ): Promise<string | null | void>;
  useSideConversation(on: boolean): Promise<boolean>;
  sendMessageWithMedia(text: string, images: string[], audio: string[]): Promise<void>;
  respondToToolCall(id: string, result: string): void;
  stopGeneration(): Promise<void>;
  unloadModel(): Promise<void>;
  forgetModelFiles?(path: string): Promise<void>;
  /** iPhone only. */
  supportedMLXTypes?(types: string[]): Promise<string[]>;
  /** Android only. */
  getNpuSupport?(): Promise<{ supported: boolean; soc?: string; reason?: string | null; driver?: string | null }>;
}
type Backend = 'cpu' | 'gpu' | 'npu';

const native = (): NativeLiteRt | undefined => NativeModules.OgaiLiteRt as NativeLiteRt | undefined;

/** Whether this app was built with LiteRT. */
export const hasLiteRt = (): boolean => !!native();

/** This phone's NPU for LiteRT, from its chip, Android version, driver, and whether it ever closed the app. */
export async function readLiteRtNpu(): Promise<LiteRtNpu | undefined> {
  const said = await native()
    ?.getNpuSupport?.()
    .catch(() => undefined);
  return said && { soc: said.soc ?? null, usable: said.supported, reason: said.reason, driver: said.driver };
}

/** Of these MLX model kinds (`model_type` in config.json), the ones this app can run. None on Android. */
export async function supportedMlxTypes(types: string[]): Promise<string[]> {
  return (await native()?.supportedMLXTypes?.(types)) ?? [];
}

/**
 * A model left the phone: what its engine saved beside it goes too. LiteRT saves files on a model's first load to
 * load faster after that, as big as the model itself. Call it once the model is unloaded and its file is gone.
 */
export async function forgetModelFiles(modelPath: string): Promise<void> {
  if (modelPath.endsWith('.litertlm')) await native()?.forgetModelFiles?.(modelPath);
}

const DEFAULT_SAMPLER = { temperature: 0.8, top_k: 40, top_p: 0.95, repeat_penalty: 1 };
/** What starts the system prompt when a model should think. Gemma reads it; for others native flips a switch. */
const THINK_MARK = '<|think|>\n';
/** The engine can stop a token or two short of a full context. */
const CONTEXT_FULL_SLACK = 2;
/** Past any normal answer to the warm-up's "Hi" (about 10 pieces). A model that never ended it held the first real
 *  message for 104 s. */
const WARM_UP_PIECES = 24;
/** Less writing time than this says nothing about speed: a short reply can arrive in one piece. */
const SHORTEST_MEASURABLE_MS = 100;
/** A native call that settled has already sent its last event. This lets the event through first. */
const LAST_EVENT_MS = 100;
const BAD_TOOL_CALL = /parse (tool|FC) calls|Status Code: 3/i;
const LOW_MEMORY = /_LOW_MEMORY$/;

/** How long a load may take. A bigger context takes longer to set up. */
export const liteRtLoadLimitMs = (context: number): number =>
  Math.min(Math.ceil(90_000 * Math.max(1, context / 4096)), 180_000);

/** The end of a reply, as native reports it. An empty one was stopped. */
interface End {
  ttft?: number;
  decodeTokensPerSecond?: number;
  prefillTokensPerSecond?: number;
  prefillTokenCount?: number;
  decodeTokenCount?: number;
  contextTokens?: number;
  endedEarly?: boolean;
  /** iOS says why it stopped. Android stops without a word when its context is full. */
  finishReason?: string;
}

interface Setup {
  system: string;
  sampler: typeof DEFAULT_SAMPLER;
  tools: string;
}

/** The conversation native holds. */
interface Held {
  chat?: string;
  setup: string;
  turns: Turn[];
  tokens: number;
}

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const positive = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
/** About how many tokens a text is, where the engine will not say. */
const roughTokens = (chars: number): number => Math.ceil(chars / 4);

/** A model in LiteRT-LM. */
export class LiteRtModel implements EngineModel {
  broken = false;
  private held: Held | undefined;
  /** Settles when native is done with the last reply. A stopped one is given back before that. */
  private ending: Promise<unknown> = Promise.resolve();
  /** False once this model's chat format is seen to leave the tools out: they then go in as words. */
  private formatTakesTools = true;

  constructor(
    private readonly engine: NativeLiteRt,
    private readonly fileName: string,
    readonly device: EngineDevice,
    /** Tokens it really has room for: native takes fewer when memory is short. */
    readonly size: number,
    readonly vision: boolean,
    readonly audio: boolean
  ) {}

  /** LiteRT-LM frees a model whole, and Apple's allocator keeps that memory (freeMemory.ts). MLX was not measured. */
  get keepsFreed(): boolean {
    return this.fileName.toLowerCase().endsWith('.litertlm');
  }

  /** LiteRT puts a whole model on one chip and does not count its layers. */
  readonly gpuLayers = 0;

  about(): About {
    return { engine_devices: [this.device], tools: true };
  }

  forget(): Promise<void> {
    this.held = undefined;
    return Promise.resolve();
  }

  async release(): Promise<void> {
    this.held = undefined;
    await this.ending;
    await this.engine.unloadModel();
  }

  /** The Pixel 11's NPU: two open conversations ran 15 turns with no loss or crash. No other chip has shown that yet,
   *  and a crash in a driver closes the app. */
  private get keepsTwo(): boolean {
    return this.device === 'tensor-tpu' && liteRtNpuSocOf(this.fileName) === 'tensorg6';
  }

  /** Write a few words, so the first real reply does not wait for the GPU's programs. */
  async warmUp(): Promise<void> {
    // The Pixel 11's NPU runs programs compiled ahead of time: nothing to prepare.
    if (this.device === 'cpu' || this.keepsTwo) return;
    try {
      await this.reset({ system: '', sampler: DEFAULT_SAMPLER, tools: '' }, []);
      let pieces = 0;
      await this.write('Hi', [], [], {
        onPiece: stop => {
          pieces += 1;
          if (pieces === WARM_UP_PIECES) stop();
        }
      });
    } catch {
      // The first reply is slower, nothing more.
    }
    this.held = undefined;
  }

  private async reset(setup: Setup, history: Turn[]): Promise<void> {
    this.held = undefined;
    const { temperature, top_k, top_p, repeat_penalty } = setup.sampler;
    const replay = history.length ? JSON.stringify(history) : '';
    const { system, tools } = this.asFormatted(setup);
    const read = await this.engine.resetConversation(system, temperature, top_k, top_p, tools, replay, repeat_penalty);
    // A model whose format has no tools never heard of them: Qwen 3.5 0.8B on LiteRT, asked to use the calculator,
    // worked the sum out by itself, and got it wrong (iPhone, 2 Jan 2027). The library says nothing about it.
    if (tools && read && !showsTools(read, tools, [system, ...history.map(turn => turn.content)])) {
      this.formatTakesTools = false;
      await this.reset(setup, history);
    }
  }

  /** The system prompt and tools as this model's chat format takes them. */
  private asFormatted({ system, tools }: Setup): Pick<Setup, 'system' | 'tools'> {
    if (!tools || this.formatTakesTools) return { system, tools };
    const thinks = system.startsWith(THINK_MARK);
    const words = toolsAsWords(JSON.parse(tools) as unknown[], thinks ? system.slice(THINK_MARK.length) : system);
    return { system: thinks ? `${THINK_MARK}${words}` : words, tools: '' };
  }

  /** Go on from what native holds, or have it read this conversation from the start. */
  private async prepare(chat: string | undefined, setup: Setup, history: Turn[]): Promise<Held> {
    const key = JSON.stringify(setup);
    const { held } = this;
    if (held && chat !== undefined && held.chat === chat && held.setup === key && goesOnFrom(held.turns, history))
      return held;
    const turns = replayable(history);
    await this.reset(setup, turns);
    const chars = turns.reduce((sum, turn) => sum + turn.content.length, setup.system.length + setup.tools.length);
    this.held = { setup: key, turns, tokens: roughTokens(chars), ...(chat !== undefined ? { chat } : {}) };
    return this.held;
  }

  /** A reply in a named chat, or one beside it that leaves the chat as it was. */
  chat(
    session: string | undefined,
    input: ChatInput,
    params: ChatParams,
    listeners: ChatListeners,
    stopper: Stopper
  ): Promise<Timed<ChatAnswer>> {
    return measured(false, () => this.reply(session, input, params, listeners, stopper));
  }

  private async reply(
    chat: string | undefined,
    input: ChatInput,
    params: ChatParams,
    listeners: ChatListeners,
    stopper: Stopper
  ): Promise<ChatAnswer> {
    await this.ending;
    if (chat !== undefined || !this.held || !this.keepsTwo) {
      try {
        return await this.answer(chat, input, params, listeners, stopper);
      } finally {
        if (chat === undefined) this.held = undefined;
      }
    }
    const kept = this.held;
    const parked = await this.engine.useSideConversation(true).catch(() => false);
    try {
      return await this.answer(undefined, input, params, listeners, stopper);
    } finally {
      await this.ending;
      const back = await this.engine.useSideConversation(false).catch(() => false);
      this.held = parked && back ? kept : undefined;
    }
  }

  private async answer(
    chat: string | undefined,
    input: ChatInput,
    params: ChatParams,
    listeners: ChatListeners,
    stopper: Stopper
  ): Promise<ChatAnswer> {
    const { system, history, text, images, audio } = readConversation(input);
    const setup: Setup = {
      system: params.thinking && !system.startsWith(THINK_MARK) ? `${THINK_MARK}${system}` : system,
      sampler: {
        temperature: params.temperature ?? DEFAULT_SAMPLER.temperature,
        top_k: params.top_k ?? DEFAULT_SAMPLER.top_k,
        top_p: params.top_p ?? DEFAULT_SAMPLER.top_p,
        repeat_penalty: params.repeat_penalty ?? DEFAULT_SAMPLER.repeat_penalty
      },
      tools: input.tools?.length ? JSON.stringify(input.tools) : ''
    };
    let streamed = false;
    const once = async (with_: Setup): Promise<ChatAnswer> => {
      const held = await this.prepare(chat, with_, history);
      const written = await this.write(text, images, audio, {
        ...listeners,
        stopper,
        ...(params.max_tokens !== undefined ? { maxPieces: params.max_tokens } : {}),
        offered: offeredTools(with_.tools ? input : { ...input, tools: undefined }),
        onPiece: () => {
          streamed = true;
        }
      });
      return this.account(held, text, written);
    };
    try {
      return await once(setup);
    } catch (error) {
      this.held = undefined;
      const said = say(error);
      if (saysTooLong(said)) throw new OgaiError(said, 413, [], 'context_full');
      // The engine gives up on a reply when a small model writes a broken tool call. It can still answer in words,
      // even after it began: what it had said led up to the call.
      if (setup.tools && BAD_TOOL_CALL.test(said)) return once({ ...setup, tools: '' });
      throw new EngineStepError(said, streamed);
    }
  }

  /** Send one message and collect what comes back. */
  private async write(
    text: string,
    images: string[],
    audio: string[],
    on: ChatListeners & {
      stopper?: Stopper;
      maxPieces?: number;
      offered?: Tools;
      onPiece?: (stop: () => void) => void;
    }
  ): Promise<Written> {
    const { engine } = this;
    const out: Written = { text: '', reasoning: '', pieces: 0, calls: [], end: {}, from: Date.now() };
    if (on.stopper?.requested) return { ...out, cut: 'stopped' };
    // A small model often writes a call into its answer: it is read out of the words, and never shown.
    const reader = new ToolRequestReader(on.offered);
    const thinking = new ToolRequestReader(on.offered && []);
    const show = (words: string): void => {
      if (!words) return;
      out.text += words;
      on.onToken?.(words);
    };
    const think = (words: string): void => {
      if (!words) return;
      out.reasoning += words;
      on.onReasoning?.(words);
    };
    const events = new NativeEventEmitter(NativeModules.OgaiLiteRt);
    const listening: { remove(): void }[] = [];
    let finish = (): void => {};
    let fail = (_: Error): void => {};
    const finished = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const cut = (why: FinishReason): void => {
      if (out.cut) return;
      out.cut = why;
      // Words still held are given back at once: after a stop nobody listens for long. Half a call is none of them.
      if (why === 'stopped') {
        think(thinking.end().text);
        show(reader.end(true).text);
      }
      const stopping = engine.stopGeneration().catch(() => {});
      // The words are given back now; the next reply waits until native has let go of this one.
      this.ending = Promise.all([stopping, this.ending]);
      finish();
    };
    const piece = (kind: 'text' | 'reasoning', words: string): void => {
      if (out.cut) return;
      out.firstAt ??= Date.now();
      if (kind === 'reasoning') think(thinking.add(words));
      else {
        // Thinking is over when the answer starts: what it held was words.
        think(thinking.end().text);
        show(reader.add(words));
      }
      out.pieces += 1;
      on.onPiece?.(() => cut('stopped'));
      if (on.maxPieces !== undefined && out.pieces >= on.maxPieces) cut('length');
    };
    const toolCall = async (json: string): Promise<void> => {
      const { id, name, arguments: args } = JSON.parse(json) as { id: string; name: string; arguments: unknown };
      const call: ToolCall = { id, type: 'function', function: { name, arguments: JSON.stringify(args ?? {}) } };
      if (!on.onToolCall) {
        out.calls.push(call);
        return cut('tool_calls');
      }
      const result = await on.onToolCall(call).catch(error => `Error: ${say(error)}`);
      engine.respondToToolCall(id, result);
    };
    const hear = (event: string, act: (body: string) => void): void => {
      listening.push(events.addListener(event, act as (body: unknown) => void));
    };
    hear('litert_token', words => piece('text', words));
    hear('litert_thinking', words => piece('reasoning', words));
    hear('litert_tool_call', json => void toolCall(json));
    hear('litert_error', said => fail(new Error(said)));
    hear('litert_complete', json => {
      out.end = json ? (JSON.parse(json) as End) : {};
      finish();
    });
    on.stopper?.onStop(() => cut('stopped'));
    const sent = engine.sendMessageWithMedia(text, images, audio);
    this.ending = sent.catch(() => {});
    sent.then(() => setTimeout(finish, LAST_EVENT_MS), fail);
    try {
      await finished;
      out.to = Date.now();
      // A call the model had no room to finish is never finished for it.
      const ranOut = out.cut === 'length' || out.end.finishReason === 'max_tokens' || Boolean(out.end.endedEarly);
      if (out.cut !== 'stopped') {
        const rest = reader.end(ranOut);
        think(thinking.end().text);
        show(rest.text);
        if (!out.calls.length && rest.calls.length) {
          out.calls.push(...sentCalls(rest.calls));
          if (!ranOut) out.cut = 'tool_calls';
        }
      }
      return out;
    } finally {
      listening.forEach(one => one.remove());
    }
  }

  /** Write down what the conversation holds now, and say how the reply went. */
  private account(held: Held, asked: string, written: Written): ChatAnswer {
    const { text, reasoning, pieces, calls, end, cut, from, firstAt, to = Date.now() } = written;
    const completion = end.decodeTokenCount ?? pieces;
    held.turns = [
      ...held.turns,
      { role: 'user', content: asked },
      ...(text.trim() ? [{ role: 'assistant' as const, content: text.trim() }] : [])
    ];
    held.tokens =
      positive(end.contextTokens) ??
      held.tokens +
        (positive(end.prefillTokenCount) ?? roughTokens(asked.length)) +
        completion +
        roughTokens(reasoning.length);
    const full = end.finishReason
      ? end.finishReason === 'max_tokens'
      : (end.contextTokens ?? 0) >= this.size - CONTEXT_FULL_SLACK;
    // A reply that called for a tool nobody answered leaves a conversation with a hole in it.
    if (cut === 'tool_calls') this.held = undefined;
    const writing = firstAt === undefined ? 0 : to - firstAt;
    const clock = pieces >= 2 && writing >= SHORTEST_MEASURABLE_MS ? ((pieces - 1) * 1000) / writing : undefined;
    const speed = positive(end.decodeTokensPerSecond) ?? clock;
    const reading = positive(end.prefillTokensPerSecond);
    // The engine times its own first word. Our clock also counts the trip through the app.
    const measured = positive(end.ttft);
    const clocked = firstAt === undefined ? undefined : firstAt - from;
    const firstWord = measured === undefined ? clocked : measured * 1000;
    return {
      text,
      ...(reasoning ? { reasoning } : {}),
      ...(calls.length ? { tool_calls: calls } : {}),
      finish_reason: cut ?? (end.endedEarly ? 'ended_early' : full ? 'context_full' : 'stop'),
      usage: {
        prompt_tokens: end.prefillTokenCount ?? 0,
        completion_tokens: completion,
        context_tokens: held.tokens
      },
      ...(reading ? { prompt_tokens_per_second: reading } : {}),
      ...(speed ? { tokens_per_second: speed } : {}),
      ...(firstWord !== undefined ? { first_token_ms: firstWord } : {})
    };
  }
}

interface Written {
  text: string;
  reasoning: string;
  /** Pieces that came: about one for each token. */
  pieces: number;
  calls: ToolCall[];
  end: End;
  /** It was cut here, not by the model. */
  cut?: FinishReason;
  from: number;
  firstAt?: number;
  to?: number;
}

/** A load that outlived its limit. Native can't be interrupted and holds one engine, so the next load waits for it. */
let overdue: Promise<unknown> = Promise.resolve();

export const loadLiteRt: Loader = async (ask, index) => {
  const { model, settings, plan } = ask;
  const chip = plan.steps[index].device;
  const engine = native();
  if (!engine) throw new EngineStepError('This app was built without LiteRT.');
  const backend: Backend = chip === 'cpu' ? 'cpu' : chip === 'tensor-tpu' ? 'npu' : 'gpu';
  const context = settings.context ?? model.ctx;
  const loading = overdue.then(() =>
    engine.loadModel(model.path, backend, !!settings.vision, !!settings.audio, context)
  );
  let got: Awaited<typeof loading>;
  try {
    got = await inTime(loading, liteRtLoadLimitMs(context), () => {});
  } catch (error) {
    const said = say(error);
    if (LOW_MEMORY.test((error as { code?: string }).code ?? '')) throw new OgaiError(said, 503, [], 'out_of_memory');
    if (said.startsWith(TIMED_OUT)) {
      overdue = loading.then(() => engine.unloadModel()).catch(() => {});
      // Another chip would only wait behind this one.
      throw new OgaiError(said, 503, [], 'load_timed_out');
    }
    throw new EngineStepError(`${plan.steps[index].runtime} did not load on ${chip}: ${said}`);
  }
  const device: EngineDevice = got.backend === backend ? chip : 'cpu';
  const missed = device === chip ? undefined : `The model did not load on ${chip}.`;
  if (missed && !staysOnCpu(ask, index, device)) {
    await engine.unloadModel().catch(() => {});
    throw new EngineStepError(missed);
  }
  const name = model.path.split('/').pop() ?? model.path;
  const loaded = new LiteRtModel(engine, name, device, got.maxNumTokens, got.vision, got.audio);
  await loaded.warmUp();
  return { engine: loaded, ...(missed ? { missed } : {}) };
};
