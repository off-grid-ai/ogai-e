import type { ChatMessage } from './chat';

/**
 * Earlier tool calls and their results, for the chat formats that can't take them. Most write them their own way, and
 * the engine turns the arguments into whatever a format wants. Some have no place for them, or refuse the roles, and
 * then a whole reply fails.
 */

const isToolTurn = ({ role, tool_calls: calls }: ChatMessage): boolean => role === 'tool' || !!calls?.length;
export const hasToolTurns = (messages: readonly ChatMessage[]): boolean => messages.some(isToolTurn);

function isObject(json: string): boolean {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** Whether every call has arguments that can be read and its result right after it. A chat that was shortened, or a
 *  reply that was stopped, can have one without the other. */
export function toolTurnsAreWhole(messages: readonly ChatMessage[]): boolean {
  let waiting = 0;
  for (const { role, tool_calls: calls = [] } of messages) {
    if (role === 'tool') {
      if (waiting === 0) return false;
      waiting -= 1;
      continue;
    }
    if (waiting > 0 || !calls.every(call => isObject(call.function.arguments))) return false;
    waiting = calls.length;
  }
  return waiting === 0;
}

type Content = ChatMessage['content'];
function partsOf(content: Content): Exclude<Content, string | undefined> {
  if (Array.isArray(content)) return content;
  return content ? [{ type: 'text', text: content }] : [];
}
const textOf = (content: Content): string =>
  partsOf(content)
    .map(({ text = '' }) => text)
    .join('\n');
const joined = (first: Content, second: Content): Content =>
  Array.isArray(first) || Array.isArray(second)
    ? [...partsOf(first), ...partsOf(second)]
    : [first, second].filter(Boolean).join('\n\n');

function asWords(message: ChatMessage): ChatMessage {
  const { role, content, tool_calls: calls, name } = message;
  if (role === 'tool')
    return { role: 'user', content: `[Tool Result: ${name ?? 'tool'}]\n${textOf(content)}\n[End Tool Result]` };
  if (!calls?.length) return message;
  const written = calls
    .map(
      ({ function: call }) =>
        `<tool_call>{"name":${JSON.stringify(call.name)},"arguments":${call.arguments}}</tool_call>`
    )
    .join('\n');
  return { role, content: content?.length ? joined(content, written) : written };
}

/** The same chat with its tool calls and results as words. A result is the user's turn, and joins the one beside it:
 *  some formats refuse two in a row. */
export function toolTurnsAsWords(messages: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let changed = false;
  for (const message of messages) {
    const changes = isToolTurn(message);
    const turn = asWords(message);
    const last = out[out.length - 1];
    if (last?.role === turn.role && (changes || changed))
      out[out.length - 1] = { ...last, content: joined(last.content, turn.content) };
    else out.push(turn);
    changed = changes;
  }
  return out;
}
