import type { ChatInput, ChatMessage } from './chat';
import { OgaiError } from './errors';

/** One side's words in a conversation. */
export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** A conversation as an engine that keeps its own history takes it: the setup, the turns so far, and what to answer. */
export interface Conversation {
  system: string;
  history: Turn[];
  text: string;
  images: string[];
  audio: string[];
}

/** Stands in for the question when a conversation starts with the assistant. */
const EARLIER_CHAT = '(Earlier in this chat.)';
const NO_ANSWER = '(No answer.)';

const words = ({ content }: ChatMessage): string =>
  typeof content === 'string'
    ? content
    : (content ?? [])
        .map(part => part.text ?? '')
        .filter(Boolean)
        .join('\n');

function media(messages: ChatMessage[]): Pick<Conversation, 'images' | 'audio'> {
  const parts = messages.flatMap(({ content }) => (Array.isArray(content) ? content : []));
  const urls = (list: (string | undefined)[]): string[] => list.filter((url): url is string => !!url);
  const read = {
    images: urls(parts.map(part => part.image_url?.url)),
    audio: urls(parts.map(part => part.input_audio?.url))
  };
  if ([...read.images, ...read.audio].some(url => /^(data|https?):/i.test(url)))
    throw new OgaiError('This engine reads pictures and sound from files on the phone. Send a file path.', 400);
  return read;
}

/** Turns that alternate, from the user to the assistant: some models' chat formats refuse anything else. */
export function replayable(turns: readonly Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const turn of turns) {
    const last = out[out.length - 1];
    if (last?.role === turn.role) last.content = `${last.content}\n\n${turn.content}`;
    else if (!last && turn.role === 'assistant') out.push({ role: 'user', content: EARLIER_CHAT }, { ...turn });
    else out.push({ ...turn });
  }
  return out[out.length - 1]?.role === 'user' ? [...out, { role: 'assistant', content: NO_ANSWER }] : out;
}

/** Read OpenAI's messages. What comes after the last answer is what the model is asked now. */
export function readConversation(input: ChatInput): Conversation {
  if (input.continue) throw new OgaiError("This engine can't write on from the start of a reply.", 501);
  const messages = input.messages ?? [{ role: 'user', content: input.prompt ?? '' }];
  const said = messages.filter(message => message.role !== 'system');
  let from = said.length;
  while (from > 0 && said[from - 1].role !== 'assistant') from -= 1;
  const asked = said.slice(from);
  if (!asked.length) throw new OgaiError('The conversation must end with something for the model to answer.', 400);
  const results = asked.filter(message => message.role === 'tool').map(words);
  const questions = asked.filter(message => message.role === 'user').map(words);
  const text = [
    ...questions,
    ...(results.length ? [`Tool results:\n${results.join('\n\n')}\n\nPlease continue based on these results.`] : [])
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    system: messages
      .filter(message => message.role === 'system')
      .map(words)
      .join('\n\n'),
    history: said
      .slice(0, from)
      .filter(message => message.role === 'user' || message.role === 'assistant')
      .map(message => ({ role: message.role as Turn['role'], content: words(message).trim() }))
      .filter(turn => turn.content !== ''),
    text,
    ...media(asked)
  };
}

/**
 * Whether an engine that holds `held` can go on from it for a conversation that says `history`. What it holds may say
 * more than the app kept (a passage added to a question, thinking left out of an answer), never less.
 */
export function goesOnFrom(held: readonly Turn[], history: readonly Turn[]): boolean {
  const kept = replayable(history);
  const mine = replayable(held);
  return (
    kept.length === mine.length &&
    kept.every((turn, i) => turn.role === mine[i].role && mine[i].content.includes(turn.content))
  );
}
