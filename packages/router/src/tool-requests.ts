// Tool calls a model wrote as text. Engines hand back calls of their own; a small model often writes one into its
// answer instead, in its own format or another model's. This is the one reader of those, for every engine and app.
// Used only when tools were offered and the engine returned no call itself.

/** A call found in a model's text, as OpenAI writes one: `arguments` is JSON, or the model's own words if unreadable. */
export interface WrittenCall {
  name: string;
  arguments: string;
}
export interface ReadReply {
  /** What is left for the person to read. */
  text: string;
  calls: WrittenCall[];
}

/** How each format opens and closes. A block with no closing tag runs to the end: the model stopped early. */
const BLOCKS: readonly { open: RegExp; close: RegExp }[] = [
  { open: /<\|tool_call_start\|>/i, close: /<\|tool_call_end\|>/i },
  { open: /<(?:mcp_)?tool_call>/i, close: /<\/(?:mcp_)?tool_call>|<tool_call\|>/i },
  { open: /<\|tool_call\|?>|<tool_call:/i, close: /<tool_call\|>|<\/tool_call>|<\|\/tool_call\|>/i },
  { open: /<?\b\w+:tool_call>?/i, close: /<\/\w+:tool_call>/i },
  { open: /<invoke\s+name="/i, close: /<\/invoke>/i },
  { open: /<function=/i, close: /<\/function>/i }
];
/** A closing tag with nothing open: the model closed a call twice. */
const STRAY = /<\/(?:mcp_)?tool_call>|<tool_call\|>|<\|tool_call_end\|>/gi;

/** Where a tag may be starting at the end of what has arrived so far, or -1. */
function halfTag(text: string): number {
  const at = text.lastIndexOf('<');
  if (at < 0) return -1;
  const tail = text.slice(at);
  return /^<\|?\/?[\w:|]*$/.test(tail) || '<invoke name="'.startsWith(tail) ? at : -1;
}

function firstBlock(text: string): { start: number; inside: number; close: RegExp } | undefined {
  let first: { start: number; inside: number; close: RegExp } | undefined;
  for (const { open, close } of BLOCKS) {
    const at = open.exec(text);
    if (!at || (first && at.index >= first.start)) continue;
    // `<invoke name="x">` and `<function=x>` carry the tool's name, so the tag itself is part of what is read.
    const named = /^<(?:invoke|function)/i.test(at[0]);
    first = { start: at.index, inside: at.index + (named ? 0 : at[0].length), close };
  }
  return first;
}

/** JSON as small models write it: Gemma's quotes, curly quotes, trailing commas and keys without quotes. */
function readJson(written: string): unknown {
  const plain = written.replace(/<\|"\|>([\s\S]*?)<\|"\|>/g, (_, said: string) => JSON.stringify(said));
  const tidy = plain.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1');
  for (const text of [plain, tidy, tidy.replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')])
    try {
      return JSON.parse(text);
    } catch {
      // The next, more forgiving reading.
    }
  return undefined;
}

/** Where the object that starts at `from` ends, or -1 while it is still open. Braces inside strings don't count. */
function objectEnd(text: string, from: number): number {
  if (from < 0) return -1;
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    if (text.startsWith('<|"|>', i)) {
      quoted = !quoted;
      i += 4;
    } else if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The arguments of a call as JSON. Words that can't be read stay as they are, so the app can ask for them again. */
function argumentsOf(value: unknown): string {
  if (typeof value !== 'string') return JSON.stringify(value ?? {});
  const read = value.trim() ? readJson(value) : {};
  return isObject(read) ? JSON.stringify(read) : value;
}

/** `{"name": …, "arguments": …}` and the other names models give those two. */
function callOf(value: unknown): WrittenCall | undefined {
  if (!isObject(value)) return undefined;
  if (isObject(value.function)) return callOf(value.function);
  const name = [value.name, value.tool, value.function].find(one => typeof one === 'string' && one.trim());
  if (typeof name !== 'string') return undefined;
  return { name: name.trim(), arguments: argumentsOf(value.arguments ?? value.parameters ?? value.args) };
}

const givesArguments = (read: Record<string, unknown>): boolean =>
  [read, isObject(read.function) ? read.function : {}].some(
    one => 'arguments' in one || 'parameters' in one || 'args' in one
  );

/** `<parameter=key>value` and `<parameter name="key">value</parameter>`. */
function parametersOf(text: string): string {
  const found: Record<string, string> = {};
  const each = /<parameter(?:=|\s+name=")([^">]+)"?>([\s\S]*?)(?=<parameter|<\/|$)/gi;
  for (const [, key, value] of text.matchAll(each)) found[key.trim()] = value.trim();
  return JSON.stringify(found);
}

/** The tool named right in front of its arguments: `call:name{`, `name({`, `name {`. */
function nameBefore(text: string): string | undefined {
  const before = text.trimEnd();
  return lastName(before.endsWith('(') ? before.slice(0, -1) : before);
}
const lastName = (text: string): string | undefined => {
  let at = text.length;
  while (at > 0 && /[\w.-]/.test(text[at - 1])) at--;
  return /^[A-Za-z_]/.test(text.slice(at)) ? text.slice(at) : undefined;
};

/** A call with no object: a name on its own, or Gemma 4's `call:name:key:value`. */
function plainCall(inside: string): WrittenCall | undefined {
  const text = inside.trim();
  const called = text.startsWith('call:');
  const [name = '', ...given] = text
    .slice(called ? 5 : 0)
    .split(':')
    .map(part => part.trim());
  const key = given[0] ?? '';
  const value = given.slice(1).join(':');
  const tool = name.replace(/\(\s*\)$/, '');
  if (!/^[A-Za-z_][\w.-]*$/.test(tool) || (!called && given.length > 0)) return undefined;
  return { name: tool, arguments: JSON.stringify(/^\w+$/.test(key) && value ? { [key]: value } : {}) };
}

/** Every call in the inside of one block. */
function callsIn(inside: string): WrittenCall[] {
  const tagged = [
    ...inside.matchAll(/<(?:invoke\s+name="|function=)([^">]+)"?>([\s\S]*?)(?=<\/(?:invoke|function)>|$)/gi)
  ];
  if (tagged.length) return tagged.map(([, name, rest]) => ({ name: name.trim(), arguments: parametersOf(rest) }));
  const calls: WrittenCall[] = [];
  let from = inside.indexOf('{');
  let at = 0;
  while (from >= 0) {
    const end = objectEnd(inside, from);
    const call = callAt(inside, at, from, end);
    if (call) calls.push(call);
    if (end < 0) return calls;
    at = end;
    from = inside.indexOf('{', end);
  }
  const plain = calls.length || at ? undefined : plainCall(inside);
  return plain ? [plain] : calls;
}

/** The call whose object runs from `from` to `end` (-1: the model ran out of room, so what it left open is closed). */
function callAt(text: string, after: number, from: number, end: number): WrittenCall | undefined {
  const written = end < 0 ? text.slice(from) : text.slice(from, end);
  const read = readJson(written) ?? (end < 0 ? closed(written) : undefined);
  const name = nameBefore(text.slice(after, from));
  if (!name) return callOf(read);
  return { name, arguments: isObject(read) ? JSON.stringify(read) : written };
}

function closed(written: string): unknown {
  for (const end of ['}', '}}', '}}}', '"}', '"}}']) {
    const read = readJson(written + end);
    if (read !== undefined) return read;
  }
  return undefined;
}

interface Found {
  start: number;
  end: number;
  call: WrittenCall;
  /** The bracket or fence around it has not closed yet. */
  open: boolean;
}

/** A call written with no tag at all: bare JSON, fenced JSON, or `name({…})`. Any answer can look like this, so it
 *  counts only when it names a tool that was offered and gives arguments. */
function untagged(text: string, offered: ReadonlySet<string>, whole: boolean): Found | undefined {
  let from = text.indexOf('{');
  while (from >= 0) {
    const end = objectEnd(text, from);
    if (end < 0 && !whole) return undefined;
    const found = untaggedAt(text, from, end, offered);
    if (found || end < 0) return found;
    from = text.indexOf('{', end);
  }
  return undefined;
}

function untaggedAt(text: string, from: number, end: number, offered: ReadonlySet<string>): Found | undefined {
  const written = end < 0 ? text.slice(from) : text.slice(from, end);
  const read = readJson(written) ?? (end < 0 ? closed(written) : undefined);
  if (!isObject(read)) return undefined;
  const name = text[from - 1] === '(' ? nameBefore(text.slice(0, from)) : undefined;
  let call: WrittenCall | undefined;
  if (name) call = { name, arguments: JSON.stringify(read) };
  else if (givesArguments(read)) call = callOf(read);
  if (!call || !offered.has(call.name)) return undefined;
  const before = text.slice(0, name ? from - name.length - 1 : from);
  const fence = /```\w*\s*$/.exec(before);
  const rest = end < 0 ? '' : text.slice(end);
  const closer = (fence && '```') ?? (name && ')') ?? '';
  const tail = rest.trimStart();
  const closes = closer !== '' && tail.startsWith(closer);
  return {
    start: fence ? fence.index : before.length,
    end: closes ? text.length - tail.length + closer.length : text.length - rest.length,
    call,
    open: !closes && closer.startsWith(tail) && closer !== ''
  };
}

/** The first keys of a call. An object that starts any other way is an answer, and streams as it comes. */
const FIRST_KEYS = ['name', 'tool', 'function', 'type', 'arguments', 'parameters', 'args'];

/** Where an untagged call may have started and not finished yet, or -1. `inWord`: the text goes on from a word that is
 *  already shown, so its first letters start no tool's name. */
function openCall(text: string, offered: ReadonlySet<string>, inWord: boolean): number {
  const found = untagged(text, offered, false);
  if (found?.open) return found.start;
  let from = text.indexOf('{');
  let end = objectEnd(text, from);
  while (end >= 0) {
    from = text.indexOf('{', end);
    end = objectEnd(text, from);
  }
  const before = from < 0 ? text : text.slice(0, from);
  if (from >= 0) {
    const key = text
      .slice(from + 1)
      .trimStart()
      .replace(/^["“]/, '');
    const name = before.endsWith('(') ? nameBefore(before) : undefined;
    if (name && offered.has(name)) return from - name.length - 1;
    if (!FIRST_KEYS.some(first => first.startsWith(key) || new RegExp(`^${first}\\W`).test(key))) return -1;
    const fence = before.search(/```\w*\s*$/);
    return fence >= 0 ? fence : from;
  }
  const fence = text.search(/`{1,3}(?:j|js|jso|json)?\s*$/);
  if (fence >= 0) return fence;
  const word = text.endsWith('(') ? text.slice(0, -1) : text;
  const name = lastName(word);
  if (inWord && name === word) return -1;
  const growing = name && [...offered].some(one => (word === text ? one.startsWith(name) : one === name));
  return growing ? word.length - name.length : -1;
}

/** The tools a reply may call, by name. None (`[]`) hides calls without making any: the last turn of a conversation
 *  that used tools often still writes one. Left out, the words are passed on as they are. */
export type Tools = readonly string[];
export type Offered = Tools | undefined;

/** Read a whole reply: the calls in it, and the words that are left. */
export function readToolRequests(reply: string, offered: Offered): ReadReply {
  const reader = new ToolRequestReader(offered);
  const text = reader.add(reply);
  const last = reader.end();
  return { text: (text + last.text).trim(), calls: last.calls };
}

/** Whether a reply only asks for tools, whatever it calls them: a small model also invents one. After the last tool
 *  turn such a reply is no answer. */
export function isOnlyToolCalls(reply: string): boolean {
  const { text } = readToolRequests(reply, []);
  if (!text) return reply.trim() !== '';
  const between = (part: string): boolean => !/[^\s;,[\]]/.test(part);
  let at = 0;
  let from = text.indexOf('{');
  if (from < 0) return false;
  while (from >= 0) {
    if (!between(text.slice(at, from))) return false;
    const end = objectEnd(text, from);
    const written = end < 0 ? text.slice(from) : text.slice(from, end);
    const read = readJson(written) ?? (end < 0 ? closed(written) : undefined);
    if (!isObject(read) || !givesArguments(read) || !callOf(read)) return false;
    if (end < 0) return true;
    at = end;
    from = text.indexOf('{', end);
  }
  return between(text.slice(at));
}

/** Reads a reply as it arrives. `add` gives back only words that are safe to show: a call, or the start of what may
 *  be one, is held. `end` gives the calls, and anything held that turned out to be words. */
export class ToolRequestReader {
  private held = '';
  /** What was shown last, to tell the middle of a word from the start of one. */
  private shown = '';
  private readonly calls: WrittenCall[] = [];
  private readonly offered: ReadonlySet<string>;
  private readonly reads: boolean;

  constructor(offered: Offered) {
    this.reads = offered !== undefined;
    this.offered = new Set(offered);
  }

  add(piece: string): string {
    if (!this.reads) return piece;
    this.held += piece;
    const out = this.take(false);
    if (out) this.shown = out.slice(-1);
    return out;
  }

  end(): ReadReply {
    return { text: this.take(true), calls: this.calls };
  }

  private take(whole: boolean): string {
    let out = '';
    for (;;) {
      const block = firstBlock(this.held);
      if (!block) break;
      const rest = this.held.slice(block.inside);
      const close = block.close.exec(rest);
      if (!close && !whole) {
        out += this.words(this.held.slice(0, block.start));
        this.held = this.held.slice(block.start);
        return out;
      }
      out += this.words(this.held.slice(0, block.start), true);
      this.keep(callsIn(close ? rest.slice(0, close.index) : rest));
      this.held = close ? rest.slice(close.index + close[0].length) : '';
    }
    if (whole) {
      out += this.words(this.held, true);
      this.held = '';
      return out;
    }
    // Finished calls go first, so the fence that closes one is not taken for the start of another.
    this.held = this.words(this.held);
    const waits = [halfTag(this.held), openCall(this.held, this.offered, /\w$/.test(out || this.shown))].filter(
      at => at >= 0
    );
    const safe = Math.min(this.held.length, ...waits);
    out += this.held.slice(0, safe);
    this.held = this.held.slice(safe);
    return out;
  }

  /** Words with any untagged call and any stray closing tag taken out. */
  private words(text: string, whole = false): string {
    let left = text;
    for (;;) {
      const found = untagged(left, this.offered, whole);
      if (!found || (found.open && !whole)) break;
      this.keep([found.call]);
      left = left.slice(0, found.start) + left.slice(found.end);
    }
    return left.replace(STRAY, '');
  }

  /** Some models write the same call twice, bare and then in a tag. It is one request. */
  private keep(found: readonly WrittenCall[]): void {
    if (!this.offered.size) return;
    for (const call of found)
      if (!this.calls.some(one => one.name === call.name && one.arguments === call.arguments)) this.calls.push(call);
  }
}

/** A call as OpenAI sends it. */
export interface SentCall {
  id: string;
  type: 'function';
  function: WrittenCall;
}
export const sentCalls = (calls: readonly WrittenCall[]): SentCall[] =>
  calls.map(call => ({ id: `call_${Math.random().toString(36).slice(2, 12)}`, type: 'function', function: call }));

const usedTool = (message: unknown): boolean => isObject(message) && (message.role === 'tool' || callsOf(message) > 0);

/** The tools a request offers, by name. */
export function offeredTools(request: { tools?: unknown; tool_choice?: unknown; messages?: unknown }): Offered {
  const { tools, tool_choice: choice, messages } = request;
  if (!Array.isArray(tools) || !tools.length) {
    return Array.isArray(messages) && messages.some(usedTool) ? [] : undefined;
  }
  if (choice === 'none') return [];
  return tools
    .map((tool: unknown) => (isObject(tool) && isObject(tool.function) ? tool.function.name : undefined))
    .filter((name): name is string => typeof name === 'string');
}

const choicesOf = (body: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(body.choices) ? body.choices.filter(isObject) : [];
const callsOf = (part: Record<string, unknown>): number =>
  Array.isArray(part.tool_calls) ? part.tool_calls.length : 0;

/** A whole chat reply, with the calls its model wrote as text moved to `tool_calls`. */
export function withWrittenCalls(body: Record<string, unknown>, offered: Offered): Record<string, unknown> {
  if (!offered || !Array.isArray(body.choices)) return body;
  const choices = body.choices.map((choice: unknown) => {
    if (!isObject(choice) || !isObject(choice.message)) return choice;
    const { message } = choice;
    if (typeof message.content !== 'string' || callsOf(message)) return choice;
    const read = readToolRequests(message.content, offered);
    if (!read.calls.length) return { ...choice, message: { ...message, content: read.text } };
    return {
      ...choice,
      message: { ...message, content: read.text || null, tool_calls: sentCalls(read.calls) },
      finish_reason: 'tool_calls'
    };
  });
  return { ...body, choices };
}

/** The same for a reply that streams: give it each frame, and send on what it gives back. */
export class WrittenCallFrames {
  private readonly readers = new Map<unknown, ToolRequestReader>();
  private readonly native = new Set<unknown>();
  /** Thinking is shown too. A call thought about is hidden and not made. */
  private readonly thoughts = new Map<unknown, ToolRequestReader>();
  private last: Record<string, unknown> | undefined;

  constructor(private readonly offered: Offered) {}

  frame(frame: Record<string, unknown>): Record<string, unknown> {
    if (!this.offered || !choicesOf(frame).length) return frame;
    this.last = frame;
    return { ...frame, choices: choicesOf(frame).map(choice => this.choice(choice)) };
  }

  /** Words still held when the engine stopped without saying it was done. */
  rest(): Record<string, unknown> | undefined {
    const choices = [...this.readers].flatMap(([index, reader]) => {
      const { text } = reader.end();
      return text ? [{ index, delta: { content: text }, finish_reason: null }] : [];
    });
    return this.last && choices.length ? { ...this.last, choices } : undefined;
  }

  private choice(choice: Record<string, unknown>): Record<string, unknown> {
    const { index } = choice;
    const delta = this.thought(index, isObject(choice.delta) ? choice.delta : {});
    if (callsOf(delta)) this.native.add(index);
    const done = typeof choice.finish_reason === 'string';
    const reader = this.readers.get(index) ?? new ToolRequestReader(this.offered);
    this.readers.set(index, reader);
    const said = typeof delta.content === 'string' ? reader.add(delta.content) : '';
    const end = done ? reader.end() : undefined;
    if (done) this.readers.delete(index);
    const text = said + (end?.text ?? '');
    const calls = this.native.has(index) ? [] : (end?.calls ?? []);
    if (typeof delta.content !== 'string' && !text && !calls.length) return { ...choice, delta };
    return {
      ...choice,
      delta: {
        ...delta,
        content: text,
        ...(calls.length ? { tool_calls: sentCalls(calls).map((call, at) => ({ index: at, ...call })) } : {})
      },
      ...(calls.length ? { finish_reason: 'tool_calls' } : {})
    };
  }

  private thought(index: unknown, delta: Record<string, unknown>): Record<string, unknown> {
    const { reasoning_content: words } = delta;
    if (typeof words !== 'string') return delta;
    const reader = this.thoughts.get(index) ?? new ToolRequestReader([]);
    this.thoughts.set(index, reader);
    return { ...delta, reasoning_content: reader.add(words) };
  }
}
