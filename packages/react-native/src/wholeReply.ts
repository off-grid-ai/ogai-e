import { AppState, Platform } from 'react-native';
import { EngineStepError } from '@ogai/router';
import { DEFAULT_MAX_TOKENS, type ChatAnswer, type ChatInput, type ChatListeners, type ChatParams } from './chat';
import type { Loaded, Stopper } from './engine';
import type { Timed } from './measure';

/**
 * iOS refuses an app the GPU while it is off screen, and llama.cpp then ends its reply and needs a fresh context. So a
 * reply the person leaves in the middle of waits for them, and goes on from its last word. LiteRT and MLX do the same
 * in Swift, where their engines are.
 */

type Write = (loaded: Loaded, input: ChatInput, params: ChatParams) => Promise<Timed<ChatAnswer>>;

/** Whether the person left the app since a moment, and when they are back. */
class Leaves {
  private left = false;
  private returned: (() => void) | undefined;
  private readonly heard = AppState.addEventListener('change', state => {
    if (state === 'background') this.left = true;
    if (state === 'active') this.returned?.();
  });

  get happened(): boolean {
    return this.left || AppState.currentState === 'background';
  }

  /** Back on screen, or stopped: then there is nothing to wait for. */
  async over(stopper: Stopper): Promise<void> {
    if (AppState.currentState !== 'active' && !stopper.requested) {
      await new Promise<void>(resolve => {
        this.returned = resolve;
        stopper.onStop(resolve);
      });
    }
    this.left = false;
  }

  forget(): void {
    this.heard.remove();
  }
}

/** What to ask for the rest of a reply. One that had only thought so far is asked again. */
function theRest(chat: ChatInput, params: ChatParams, said: ChatAnswer): [ChatInput, ChatParams] {
  const most = params.max_tokens ?? DEFAULT_MAX_TOKENS;
  const left = { ...params, max_tokens: most > 0 ? Math.max(1, most - said.usage.completion_tokens) : most };
  if (!said.text) return [chat, left];
  const { messages } = chat;
  if (!messages) return [{ ...chat, prompt: `${chat.prompt ?? ''}${said.text}` }, left];
  const opening = chat.continue ? messages[messages.length - 1].content : '';
  const before = chat.continue ? messages.slice(0, -1) : messages;
  const content = `${typeof opening === 'string' ? opening : ''}${said.text}`;
  // It has thought already.
  return [
    { ...chat, messages: [...before, { role: 'assistant', content }], continue: true },
    { ...left, thinking: false }
  ];
}

/** Two parts of one reply. Its first word and the reading of its chat are the first part's, its end the second's. */
function joined(first: Timed<ChatAnswer>, second: Timed<ChatAnswer>): Timed<ChatAnswer> {
  const [a, b] = [first.value, second.value];
  const reasoning = [a.reasoning, b.reasoning].filter(Boolean).join('\n\n');
  const firstWord = a.first_token_ms ?? b.first_token_ms;
  const reading = a.prompt_tokens_per_second ?? b.prompt_tokens_per_second;
  return {
    ...second,
    ms: first.ms + second.ms,
    value: {
      ...b,
      text: a.text + b.text,
      ...(reasoning ? { reasoning } : {}),
      usage: {
        ...b.usage,
        prompt_tokens: a.usage.prompt_tokens || b.usage.prompt_tokens,
        completion_tokens: a.usage.completion_tokens + b.usage.completion_tokens
      },
      ...(reading ? { prompt_tokens_per_second: reading } : {}),
      ...(firstWord !== undefined ? { first_token_ms: firstWord } : {})
    }
  };
}

const NOTHING: Timed<ChatAnswer> = {
  ms: 0,
  value: { text: '', finish_reason: 'ended_early', usage: { prompt_tokens: 0, completion_tokens: 0 } }
};
const hasWords = ({ value }: Timed<ChatAnswer>): boolean => !!(value.text || value.reasoning);

/** Write a reply to its end, also when the person leaves the app before that. Also gives the model that ended it. */
export async function wholeReply(
  loaded: Loaded,
  /** Loads the model again, in its place. */
  fresh: () => Promise<Loaded>,
  write: Write,
  chat: ChatInput,
  params: ChatParams,
  listeners: ChatListeners,
  stopper: Stopper
): Promise<{ loaded: Loaded; reply: Timed<ChatAnswer> }> {
  if (Platform.OS !== 'ios' || !loaded.engine.writesOn) return { loaded, reply: await write(loaded, chat, params) };
  const leaves = new Leaves();
  let on = loaded;
  let reply = NOTHING;
  try {
    for (;;) {
      try {
        reply = joined(reply, await write(on, ...theRest(chat, params, reply.value)));
      } catch (error) {
        const beforeAWord = error instanceof EngineStepError && !error.outputStarted;
        if (!(leaves.happened && beforeAWord)) throw error;
      }
      const { finish_reason: end, tool_calls: calls } = reply.value;
      if (end !== 'ended_early' || calls || !leaves.happened) return { loaded: on, reply };
      await leaves.over(stopper);
      if (stopper.requested)
        return { loaded: on, reply: { ...reply, value: { ...reply.value, finish_reason: 'stopped' } } };
      on = await fresh();
      if (reply.value.reasoning && !reply.value.text) listeners.onReasoning?.('\n\n'); // it thinks again
    }
  } catch (error) {
    // The words that were written stay, as a reply that ended early.
    if (!hasWords(reply)) throw error;
    return { loaded: on, reply };
  } finally {
    leaves.forget();
  }
}
