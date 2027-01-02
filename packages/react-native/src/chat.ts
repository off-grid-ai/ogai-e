import type { CompletionParams, LlamaContext, NativeCompletionResult, TokenData } from '@ogai/llama.rn';
import {
  cutOffCalls,
  EngineStepError,
  offeredTools,
  readToolRequests,
  sentCalls,
  ToolRequestReader
} from '@ogai/router';
import { llamaDeviceRow } from './chips';
import { engineFailed, OgaiError } from './errors';
import type { Stopper } from './engine';
import type { LlamaModel } from './llama';
import { hasChat, restoreChat, saveChat } from './sessions';
import { hasToolTurns, toolTurnsAreWhole, toolTurnsAsWords } from './toolTurns';

export interface ChatMessage {
  role: string;
  content?:
    | string
    | {
        type: string;
        text?: string;
        image_url?: { url?: string };
        input_audio?: { format: string; url?: string; data?: string };
      }[];
  /** Tools the assistant asked for in this turn. Each is answered by a 'tool' message right after it. */
  tool_calls?: ToolCall[];
  /** On a 'tool' message: the call it answers, and the tool's name. */
  tool_call_id?: string;
  name?: string;
}

/** What a chat asks for, in OpenAI's names. */
export interface ChatInput {
  messages?: ChatMessage[];
  /** Text the model writes on from, as it is, without the model's chat format. */
  prompt?: string;
  tools?: unknown[];
  tool_choice?: string;
  /** The last message is the start of the assistant's reply: write on from its last word. */
  continue?: boolean;
}

/** LiteRT has no `stop`, `thinking_budget` or `context_shift` and leaves them out. */
export interface ChatParams {
  /** Left out: 512, or as long as the model wants on LiteRT. */
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  /** Above 1, a word already in the last 64 tokens is less likely again, so a small model does not go round in circles.
   *  1 is off. Every engine takes it, except LiteRT on an NPU, which samples by itself. */
  repeat_penalty?: number;
  /** Words that end a reply. A chat also ends at the marks models close a turn with. */
  stop?: string[];
  /** Let a model that can think do so before it answers. Off unless asked for. */
  thinking?: boolean;
  /** Tokens it may think for before it has to answer. */
  thinking_budget?: number;
  /** How thinking is told apart from the answer. Left out: from the model's own chat format ('auto'), or not at all with
   *  `thinking` off. */
  reasoning_format?: 'none' | 'auto' | 'deepseek';
  /** When the chat is longer than the context, drop its oldest part and go on. A chip that can't stops at a full
   *  context instead, with `finish_reason: 'context_full'` and the words it had written. */
  context_shift?: boolean;
}

/** Why a reply ended. 'ended_early' is a chip that failed part way: what it wrote is kept. */
export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'context_full' | 'stopped' | 'ended_early';

export interface ToolCall {
  id?: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatListeners {
  /**
   * Answers a tool call. LiteRT holds its reply open while the tool runs and goes on from the result. The other
   * engines, and LiteRT without this, end the reply with `tool_calls` instead.
   */
  onToolCall?: (call: ToolCall) => Promise<string>;
  onToken?: (text: string) => void;
  onReasoning?: (text: string) => void;
}

export interface ChatAnswer {
  text: string;
  reasoning?: string;
  tool_calls?: ToolCall[];
  finish_reason: FinishReason;
  /** `context_tokens`: what the whole chat takes now, where the engine says. */
  usage: { prompt_tokens: number; completion_tokens: number; context_tokens?: number };
  prompt_tokens_per_second?: number;
  tokens_per_second?: number;
  first_token_ms?: number;
}

export const DEFAULT_MAX_TOKENS = 512;
/** The driver's own error is stuck to the context: nothing more comes from it until it is loaded again. */
const CHIP_FAILED = /^RNLlama: context needs reload/;
const CONTEXT_BROKEN = /context needs reload|failed to evaluate chunks|error state/i;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The new part of a text the engine sends whole each time. */
function added(next: string | undefined, before: string): string {
  if (!next) return '';
  return next.startsWith(before) ? next.slice(before.length) : next;
}

function finishReason(end: Partial<NativeCompletionResult>, context: number, toolCalls: number): FinishReason {
  if (end.interrupted) return 'stopped';
  if (end.stopped_limit || end.truncated) return 'length';
  if (end.context_full) return 'context_full';
  if (end.stopped_eos || end.stopped_word) return toolCalls ? 'tool_calls' : 'stop';
  // With context shift off the engine stops at a full context without saying so.
  if ((end.tokens_evaluated ?? 0) + (end.tokens_predicted ?? 0) >= context - 1) return 'context_full';
  if (toolCalls && end.stopped_eos !== false) return 'tool_calls';
  // No end of text, no stop word, no limit and no stop: iOS refuses GPU work in the background this way, for one.
  return end.stopped_eos === false ? 'ended_early' : 'stop';
}

/** Marks that close a turn. A model sometimes writes one as words, which the engine does not take as the end. */
const TURN_ENDS = ['</s>', '<|end|>', '<|eot_id|>'];

/** The chat as this model's format takes it: with its tool turns as they are when it can write them, else as words. */
async function readable(loaded: LlamaModel, input: ChatInput, params: ChatParams): Promise<ChatMessage[] | undefined> {
  const { messages } = input;
  if (!messages || !hasToolTurns(messages)) return messages;
  if (!loaded.about().tools || !toolTurnsAreWhole(messages)) return toolTurnsAsWords(messages);
  try {
    await loaded.context.getFormattedChat(messages, null, {
      jinja: true,
      add_generation_prompt: true,
      enable_thinking: params.thinking === true,
      ...(input.tools?.length ? { tools: input.tools } : {})
    });
    return messages;
  } catch {
    return toolTurnsAsWords(messages);
  }
}

async function promptFor(
  context: LlamaContext,
  input: ChatInput,
  params: ChatParams
): Promise<Pick<CompletionParams, 'messages' | 'prompt' | 'media_paths'>> {
  const messages = input.messages;
  if (!messages) return { prompt: input.prompt ?? '' };
  if (!input.continue) return { messages };
  const opening = messages[messages.length - 1];
  if (opening?.role !== 'assistant' || typeof opening.content !== 'string')
    throw new OgaiError('To continue a reply, end "messages" with the assistant text to go on from.', 400);
  // A model's chat format always closes the last assistant message, so the open one is written after it.
  const chat = await context.getFormattedChat(messages.slice(0, -1), null, {
    jinja: true,
    add_generation_prompt: true,
    enable_thinking: params.thinking === true,
    ...(input.tools?.length ? { tools: input.tools } : {})
  });
  // Some formats start every reply with its thinking. The words to go on from are the answer, so it is over.
  const start = chat.prompt.replace(/<think>\s*$/, '<think>\n\n</think>\n\n');
  return {
    prompt: `${start}${opening.content}`,
    ...(chat.media_paths?.length ? { media_paths: chat.media_paths } : {})
  };
}

/** Off where the chip crashes on it, whatever was asked for. */
function contextShift({ device }: LlamaModel, { context_shift: asked }: ChatParams): { ctx_shift?: boolean } {
  if (!llamaDeviceRow(device).shifts) return { ctx_shift: false };
  return asked === undefined ? {} : { ctx_shift: asked };
}

/** Write a reply on the loaded model. */
export async function chatOn(
  loaded: LlamaModel,
  input: ChatInput,
  params: ChatParams,
  listeners: ChatListeners,
  stopper: Stopper
): Promise<ChatAnswer> {
  const { context } = loaded;
  const stopped: ChatAnswer = {
    text: '',
    finish_reason: 'stopped',
    usage: { prompt_tokens: 0, completion_tokens: 0 }
  };
  const messages = await readable(loaded, input, params);
  const prompt = await promptFor(context, { ...input, ...(messages ? { messages } : {}) }, params);
  const request: CompletionParams = {
    ...prompt,
    n_predict: params.max_tokens ?? DEFAULT_MAX_TOKENS,
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    ...(params.top_p !== undefined ? { top_p: params.top_p } : {}),
    ...(params.top_k !== undefined ? { top_k: params.top_k } : {}),
    ...(params.repeat_penalty !== undefined ? { penalty_repeat: params.repeat_penalty } : {}),
    ...(messages || params.stop
      ? { stop: [...new Set([...(messages ? TURN_ENDS : []), ...(params.stop ?? [])])] }
      : {}),
    ...contextShift(loaded, params),
    // These shape the model's chat format; plain text has none.
    ...(prompt.messages
      ? {
          jinja: true,
          enable_thinking: params.thinking === true,
          reasoning_format: params.reasoning_format ?? (params.thinking === false ? 'none' : 'auto'),
          ...(input.tools?.length ? { tools: input.tools, tool_choice: input.tool_choice ?? 'auto' } : {})
        }
      : {}),
    ...(params.thinking && params.thinking_budget !== undefined
      ? { thinking_budget_tokens: params.thinking_budget }
      : {})
  };

  // A small model often writes a call into its answer: it is read out of the words, and never shown.
  const offered = messages ? offeredTools(input) : undefined;
  const reader = new ToolRequestReader(offered);
  const thinking = new ToolRequestReader(offered && []);
  let text = '';
  let reasoning = '';
  let raw = '';
  let words = 0;
  let firstAt: number | undefined;
  let streamedCalls: ToolCall[] = [];
  let stopSent = false;
  const stopNow = async (): Promise<void> => {
    try {
      await context.stopCompletion();
    } catch {
      // Nothing is running to stop.
    }
  };
  if (stopper.requested) return stopped;

  /** Thinking is over when the answer starts: what it held was words. */
  const endThinking = (): void => {
    const last = thinking.end().text;
    if (last) listeners.onReasoning?.(last);
  };
  stopper.onStop(() => {
    // Words still held are given back at once: after a stop nobody listens for long. Half a call is none of them.
    endThinking();
    const last = reader.end(true).text;
    if (last) listeners.onToken?.(last);
    void stopNow();
  });

  const from = Date.now();
  const onPiece = (data: TokenData): void => {
    // The engine forgets a stop that lands while a reply is still starting, so it is sent again at the first word.
    if (stopper.requested && !stopSent) {
      stopSent = true;
      void stopNow();
    }
    if (data.tool_calls?.length) streamedCalls = data.tool_calls;
    if (!data.token) return;
    words += 1;
    firstAt ??= Date.now();
    raw += data.token;
    if (stopper.requested) return;
    const thought = added(data.reasoning_content, reasoning);
    if (data.reasoning_content) reasoning = data.reasoning_content;
    // While a reply is only marks so far (the start of its thinking, or of a tool call) the engine has text and no
    // answer. An engine that reads no marks at all sends the word alone, and the word is the answer.
    const unread = data.accumulated_text === undefined && !data.reasoning_content;
    const whole = data.content ?? (unread ? `${text}${data.token}` : undefined);
    const answer = added(whole, text);
    if (whole) text = whole;
    const aloud = thought && thinking.add(thought);
    if (aloud) listeners.onReasoning?.(aloud);
    if (answer) endThinking();
    const shown = answer && reader.add(answer);
    if (shown) listeners.onToken?.(shown);
  };

  let end: Partial<NativeCompletionResult>;
  try {
    end = await context.completion(request, onPiece);
  } catch (error) {
    const said = message(error);
    if (CONTEXT_BROKEN.test(said)) loaded.broken = true;
    // Words already reached the caller: they stay, as a reply that ended early.
    if (CHIP_FAILED.test(said) && words > 0) {
      end = { stopped_eos: false, interrupted: stopper.requested, tokens_predicted: words };
    } else {
      if (engineFailed(said)) await context.clearCache(true).catch(() => {});
      // Before the first word the next chip can still answer; after it, a second voice would be a silent mix-up.
      throw new EngineStepError(said, words > 0);
    }
  }

  if (!stopper.requested) endThinking();
  // A call the model had no room to finish is never finished for it.
  const cut = finishReason(end, loaded.size, 0) !== 'stop';
  const held = stopper.requested ? '' : reader.end(cut).text;
  if (held) listeners.onToken?.(held);
  const made = end.tool_calls?.length ? end.tool_calls : streamedCalls;
  const asked = cutOffCalls(
    made.map(call => call.function),
    cut
  );
  const own = made.map((call, at) => ({ ...call, function: asked[at] }));
  const thoughts = end.reasoning_content || reasoning;
  // `text` is everything as written, thinking and tool marks included. It is the answer only when it holds neither.
  const written = end.content || text || (thoughts || own.length ? '' : end.text || raw);
  const read = offered ? readToolRequests(written, offered, cut) : { text: written, calls: [] };
  const calls: ToolCall[] = own.length || stopper.requested ? own : sentCalls(read.calls);
  const reason = finishReason(end, loaded.size, calls.length);
  if (reason === 'ended_early') loaded.broken = true;
  return {
    text: read.text,
    ...(thoughts ? { reasoning: readToolRequests(thoughts, offered && []).text } : {}),
    ...(calls.length ? { tool_calls: calls } : {}),
    finish_reason: reason,
    usage: { prompt_tokens: end.tokens_evaluated ?? 0, completion_tokens: end.tokens_predicted ?? words },
    ...(end.timings?.prompt_per_second ? { prompt_tokens_per_second: end.timings.prompt_per_second } : {}),
    ...(end.timings?.predicted_per_second ? { tokens_per_second: end.timings.predicted_per_second } : {}),
    ...(firstAt !== undefined ? { first_token_ms: firstAt - from } : {})
  };
}

/** A state can be put back only where it was shown to answer right: not on an Android GPU, and not with drafting. */
const keepsChats = (loaded: LlamaModel): boolean =>
  loaded.device !== 'opencl' && loaded.device !== 'vulkan' && !loaded.settings.speculative;

/**
 * Get the model ready for this chat. Coming back to a chat puts back what the model had read of it. A new chat keeps
 * what is loaded: the engine compares it with the new prompt and reuses the start they share (the instructions and
 * tools), dropping everything after it.
 */
async function openChat(loaded: LlamaModel, chat: string): Promise<void> {
  if (loaded.session === chat) return;
  const { context, model, session } = loaded;
  if (!keepsChats(loaded)) {
    await context.clearCache(true).catch(() => {});
  } else {
    if (session) await saveChat(context, model.path, session);
    if (await hasChat(model.path, chat)) {
      await context.clearCache(true).catch(() => {});
      await restoreChat(context, model.path, chat);
    }
  }
  loaded.session = chat;
}

/** Keep what the model has read of its chat in a file, so the chat goes on from there after the app is closed. */
export async function keepChat(loaded: LlamaModel): Promise<void> {
  if (loaded.session && keepsChats(loaded)) await saveChat(loaded.context, loaded.model.path, loaded.session);
}

/** Run a reply in its chat, or beside the chat the model holds, which then goes on as if nothing came between. */
export async function inChat<T>(loaded: LlamaModel, chat: string | undefined, reply: () => Promise<T>): Promise<T> {
  if (chat !== undefined) {
    await openChat(loaded, chat);
    return reply();
  }
  const { context } = loaded;
  const held =
    !!loaded.session &&
    keepsChats(loaded) &&
    typeof context.holdState === 'function' &&
    (await context.holdState().catch(() => false));
  try {
    return await reply();
  } finally {
    if (held && !loaded.broken) await context.restoreHeldState().catch(() => false);
  }
}
