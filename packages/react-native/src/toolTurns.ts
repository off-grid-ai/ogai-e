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

/** Whether what a model reads has the tools in it, beside the words of the chat itself. `tools` is the list as JSON. */
export function showsTools(read: string, tools: string, chat: readonly string[]): boolean {
  const format = chat.reduce((rest, words) => (words.trim() ? rest.split(words.trim()).join('') : rest), read);
  return (JSON.parse(tools) as { function?: { name?: string } }[]).some(
    tool => !tool.function?.name || format.includes(tool.function.name)
  );
}

/**
 * The tools as words at the top of the system prompt, for a chat format with no place for them, word for word as
 * Qwen 3.5 was trained on them. Under an app's whole prompt and four tools its 0.8B called the calculator for 11 of 12
 * sums with these words, and for none when asked for calls in another shape (2 Jan 2027, a tool that says plainly when to
 * call it). Calls are read from the reply (ToolRequestReader).
 */
export function toolsAsWords(tools: readonly unknown[], system: string): string {
  const offer = `# Tools

You have access to the following functions:

<tools>
${tools.map(tool => JSON.stringify(tool)).join('\n')}
</tools>

If you choose to call a function ONLY reply in the following format with NO suffix:

<tool_call>
<function=example_function_name>
<parameter=example_parameter_1>
value_1
</parameter>
<parameter=example_parameter_2>
This is the value for the second parameter
that can span
multiple lines
</parameter>
</function>
</tool_call>

<IMPORTANT>
Reminder:
- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags
- Required parameters MUST be specified
- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after
- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls
</IMPORTANT>`;
  return system ? `${offer}\n\n${system}` : offer;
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
