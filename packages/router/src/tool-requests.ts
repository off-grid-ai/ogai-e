// Tool calls a model wrote as text. Engines hand back calls of their own; a small model often writes one into its
// answer instead, in its own format or another model's. This is the one reader of those, for every engine and app.
// Used only when tools were offered and the engine returned no call itself.

import { offeredTool, resolveToolName } from './tool-names';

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

/** How each format opens and closes. A block with no closing tag runs to the end: the model stopped early.
 *  `sure`: a mark no answer uses. The other tags can also be words, in an answer that explains them. */
const BLOCKS: readonly { open: RegExp; close: RegExp; sure?: true }[] = [
  { open: /<\|tool_call_start\|>/i, close: /<\|tool_call_end\|>/i, sure: true },
  { open: /<\|tool_call\|?>/i, close: /<tool_call\|>|<\/tool_call>|<\|\/tool_call\|>/i, sure: true },
  { open: /<(?:mcp_)?tool_call[>:]/i, close: /<\/(?:mcp_)?tool_call>|<tool_call\|>/i },
  { open: /<?\b\w+:tool_call>?/i, close: /<\/\w+:tool_call>/i },
  { open: /<invoke\s+name="[^">]*"?>?/i, close: /<\/invoke>/i },
  { open: /<function=[^>\s]*>?/i, close: /<\/function>/i }
];
/** A closing tag with nothing open: the model closed a call twice. */
const STRAY = /<\/(?:mcp_)?tool_call>|<tool_call\|>|<\|tool_call_end\|>/gi;
/** The ones no answer uses. The other can be a word, in an answer that explains it. */
const SURE_STRAY = /<tool_call\|>|<\|tool_call_end\|>/gi;

/** Where a tag may be starting at the end of what has arrived so far, or -1. */
function halfTag(text: string): number {
  const at = text.lastIndexOf('<');
  if (at < 0) return -1;
  const tail = text.slice(at);
  return /^<\|?\/?[\w:|]*$/.test(tail) || '<invoke name="'.startsWith(tail) ? at : -1;
}

/** Whether `to` is inside a quoted value of the object the text starts with. */
function inQuotes(text: string, to: number): boolean {
  const from = text.indexOf('{');
  if (from < 0 || from > to || text.slice(0, from).includes('<')) return false;
  let quoted = false;
  for (let i = from; i < to; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
  }
  return quoted;
}

/** Where a block closes. `broken`: only inside a value that was never ended, so what is in it is not whole. */
function closing(text: string, close: RegExp): { at: number; end: number; broken: boolean } | undefined {
  const found = [...text.matchAll(new RegExp(close.source, 'gi'))].map(one => ({
    at: one.index,
    end: one.index + one[0].length
  }));
  const real = found.find(one => !inQuotes(text, one.at));
  if (real) return { ...real, broken: false };
  return found[0] && { ...found[0], broken: true };
}

interface Block {
  start: number;
  /** Where its words start, for reading the calls in it. */
  inside: number;
  /** Where its opening tag ends. */
  after: number;
  close: RegExp;
  sure: boolean;
}

function firstBlock(text: string): Block | undefined {
  let first: Block | undefined;
  for (const { open, close, sure = false } of BLOCKS) {
    const at = open.exec(text);
    if (!at || (first && at.index >= first.start)) continue;
    // `<invoke name="x">` and `<function=x>` carry the tool's name, so the tag itself is part of what is read.
    const named = /^<(?:invoke|function)/i.test(at[0]);
    const after = at.index + at[0].length;
    first = { start: at.index, inside: named ? at.index : after, after, close, sure };
  }
  return first;
}

/** Whether what follows an opening tag is a call: more tags, an object, or a tool's name and its arguments. Words are
 *  an answer about the tag. Undefined while too little has arrived to tell. */
function startsCall(text: string, block: Block, whole: boolean): boolean | undefined {
  if (block.sure) return true;
  const rest = text.slice(block.after).trimStart();
  const tag = text.slice(block.start, block.after);
  if (block.inside === block.start && !tag.endsWith('>')) return rest || whole ? false : undefined;
  if (/^(?:[<{[]|```|call:)/i.test(rest)) return true;
  if (/^[A-Za-z_][\w.:/-]*\s*[({<]/.test(rest)) return true;
  const more = rest === '' || /^(?:`{1,2}|[A-Za-z_][\w.:/-]*\s*)$/.test(rest);
  return more ? whole || undefined : false;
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

/** Where the next object starts, at or after `from`, or -1. A brace in words (`{ so`) opens none, unless it closes. */
function nextObject(text: string, from: number): number {
  let at = text.indexOf('{', from);
  while (at >= 0 && objectEnd(text, at) < 0 && !/^\{\s*(?:["“<}]|[A-Za-z_][\w-]*\s*(?::|$)|$)/.test(text.slice(at)))
    at = text.indexOf('{', at + 1);
  return at;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The arguments of a call as JSON. Words that can't be read stay as they are, so the app can ask for them again. */
function argumentsOf(value: unknown): string {
  if (typeof value !== 'string') return JSON.stringify(value ?? {});
  const read = value.trim() ? readJson(value) : {};
  return isObject(read) ? JSON.stringify(read) : value;
}

/** A call whose object can't be read: the name it gives, and its arguments as they were written. */
function unreadCall(written: string): WrittenCall | undefined {
  const name = /["'“]?\b(?:name|tool)["'”]?\s*:\s*["'“]([\w.:/-]+)["'”]/.exec(written)?.[1];
  const given = /["'“]?\b(?:arguments|parameters|args)["'”]?\s*:\s*/.exec(written);
  return name && given ? { name, arguments: written.slice(given.index + given[0].length) } : undefined;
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

/** What a tool is, not a call of it: `{"name": …, "description": …, "parameters": {"type": "object", …}}`. */
const describesTool = (read: Record<string, unknown>): boolean =>
  [read, isObject(read.function) ? read.function : {}].some(
    one =>
      typeof one.description === 'string' ||
      (isObject(one.parameters) && one.parameters.type === 'object' && isObject(one.parameters.properties))
  );

/** Nothing but the name of a tool: a call that needs no arguments. */
const onlyNames = (read: Record<string, unknown>): boolean =>
  Object.keys(read).every(key => ['name', 'tool'].includes(key));

/** A list or an object given as a parameter. Anything else is the text it was written as: `12` may be a house number. */
const valueOf = (written: string): unknown => (/^[{[]/.test(written) ? (readJson(written) ?? written) : written);

/** `<parameter=key>value` and `<parameter name="key">value</parameter>`, or one JSON object, as Llama gives them. A
 *  value can hold tags of its own, such as a page to save, so only the tags of a call end it. */
function parametersOf(text: string): string {
  if (text.trimStart().startsWith('{')) return argumentsOf(text.trim());
  const found: Record<string, unknown> = {};
  const each = /<parameter(?:=|\s+name=")([^">]+)"?>([\s\S]*?)(?=<\/?parameter\b|<\/function>|<\/invoke>|$)/gi;
  for (const [, key, value] of text.matchAll(each)) found[key.trim()] = valueOf(value.trim());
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

const ESCAPES = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r']
]);
const PYTHON_WORDS: Record<string, unknown> = {
  True: true,
  False: false,
  None: null,
  true: true,
  false: false,
  null: null
};

/** Reads calls written the way Python writes them, as LFM does: `[web_search(query="cats", limit=3)]`. */
class PythonCalls {
  private at = 0;
  constructor(private readonly text: string) {}

  /** Every call, or undefined when the words are anything else. */
  read(): WrittenCall[] | undefined {
    const calls: WrittenCall[] = [];
    const listed = this.takes('[');
    while (!this.done()) {
      if (listed && this.takes(']')) break;
      const call = this.call();
      if (!call) return undefined;
      calls.push(call);
      this.takes(',');
    }
    return this.done() && calls.length ? calls : undefined;
  }

  private done(): boolean {
    this.match(/\s*/y);
    return this.at >= this.text.length;
  }

  private match(what: RegExp): string | undefined {
    what.lastIndex = this.at;
    const found = what.exec(this.text)?.[0];
    if (found !== undefined) this.at += found.length;
    return found;
  }

  private takes(mark: string): boolean {
    this.match(/\s*/y);
    if (!this.text.startsWith(mark, this.at)) return false;
    this.at += mark.length;
    return true;
  }

  private call(): WrittenCall | undefined {
    this.match(/\s*/y);
    const name = this.match(/[A-Za-z_][\w.-]*/y);
    if (!name || !this.takes('(')) return undefined;
    const given = this.pairs(')', '=', () => this.match(/[A-Za-z_]\w*/y));
    return given && { name, arguments: JSON.stringify(given) };
  }

  private pairs(close: string, between: string, key: () => unknown): Record<string, unknown> | undefined {
    const found: [string, unknown][] = [];
    while (!this.takes(close)) {
      this.match(/\s*/y);
      const name = key();
      if (typeof name !== 'string' || !this.takes(between)) return undefined;
      const value = this.value();
      if (value === undefined) return undefined;
      found.push([name, value]);
      if (!this.takes(',') && !this.text.slice(this.at).trimStart().startsWith(close)) return undefined;
    }
    return Object.fromEntries(found);
  }

  /** A value, or undefined when it can't be read. */
  private value(): unknown {
    if (this.takes('{')) return this.pairs('}', ':', () => this.words());
    if (this.takes('[')) return this.list();
    const said = this.words();
    if (said !== undefined) return said;
    const number = this.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/y);
    if (number !== undefined) return Number(number);
    const word = this.match(/[A-Za-z]+/y);
    return word !== undefined && Object.hasOwn(PYTHON_WORDS, word) ? PYTHON_WORDS[word] : undefined;
  }

  private list(): unknown[] | undefined {
    const found: unknown[] = [];
    while (!this.takes(']')) {
      const value = this.value();
      if (value === undefined) return undefined;
      found.push(value);
      if (!this.takes(',') && !this.text.slice(this.at).trimStart().startsWith(']')) return undefined;
    }
    return found;
  }

  private words(): string | undefined {
    this.match(/\s*/y);
    const written = this.match(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/y);
    return written?.slice(1, -1).replace(/\\(u[\da-fA-F]{4}|[\s\S])/g, (_, one: string) => {
      if (one.length > 1) return String.fromCharCode(parseInt(one.slice(1), 16));
      return ESCAPES.get(one) ?? one;
    });
  }
}

/** Calls written the Python way. One that can't be read, or was cut off, keeps its own words as its arguments. */
function pythonCalls(inside: string): WrittenCall[] | undefined {
  const first = /^(?:\[\s*)?([A-Za-z_][\w.-]*)\((?:\s*[A-Za-z_]\w*\s*=|\s*\))/.exec(inside.trimStart());
  if (!first) return undefined;
  const own = inside.slice(inside.indexOf('(') + 1);
  return new PythonCalls(inside).read() ?? [{ name: first[1], arguments: own }];
}

/** Whether a reply stopped before the model was done: it ran out of room, or it ended without saying why. */
export const wasCutOff = (finishReason: unknown): boolean => !finishReason || finishReason === 'length';

/** The calls of a reply, where `cut` says the model ran out of room in the last one. Cut off right after its name it
 *  has no arguments yet, and a tool would take that for a call without any: it is an object nobody finished. */
export function cutOffCalls<T extends { arguments: string }>(calls: readonly T[], cut: boolean): T[] {
  const last = calls.at(-1);
  return cut && last && !last.arguments.trim() ? [...calls.slice(0, -1), { ...last, arguments: '{' }] : [...calls];
}

/** Every call in the inside of one block. `cut`: the model ran out of room in it, so a call it had not finished is
 *  given in its own unfinished words. Half a call must never run as a whole one. */
function callsIn(inside: string, cut: boolean): WrittenCall[] {
  const tagged = [
    ...inside.matchAll(/<(?:invoke\s+name="|function=)([^">]+)"?>([\s\S]*?)(<\/(?:invoke|function)>|$)/gi)
  ];
  if (tagged.length)
    return tagged.map(([, name, rest, end]) => ({
      name: name.trim(),
      arguments: cut && !end ? rest : parametersOf(rest)
    }));
  const python = pythonCalls(inside);
  if (python) return python;
  const calls: WrittenCall[] = [];
  let from = inside.indexOf('{');
  let at = 0;
  while (from >= 0) {
    const end = objectEnd(inside, from);
    const call = callAt(inside, at, from, end, cut);
    if (call) calls.push(call);
    if (end < 0) return calls;
    at = end;
    from = inside.indexOf('{', end);
  }
  const plain = calls.length || at || cut ? undefined : plainCall(inside);
  return plain ? [plain] : calls;
}

/** The call whose object runs from `from` to `end` (-1: it was left open). A model that stopped by itself only forgot
 *  to close it. One that was `cut` off had more to say. */
function callAt(text: string, after: number, from: number, end: number, cut: boolean): WrittenCall | undefined {
  const written = end < 0 ? text.slice(from) : text.slice(from, end);
  const read = readJson(written) ?? (end < 0 && !cut ? closed(written) : undefined);
  const name = nameBefore(text.slice(after, from));
  if (!name) return read === undefined ? unreadCall(written) : callOf(read);
  return { name, arguments: isObject(read) ? JSON.stringify(read) : written };
}

/** What closes a text that was cut off in the middle. `escaping`: it ends on the backslash of a `\n`. */
function closers(written: string): { ending: string; escaping: boolean } {
  let brackets = '';
  let quote = '';
  let i = 0;
  while (i < written.length) {
    const gemma = written.startsWith('<|"|>', i);
    const mark = gemma ? '<|"|>' : written[i];
    if (quote) {
      if (mark === '\\') i++;
      else if (mark === quote) quote = '';
    } else if (gemma || mark === '"') quote = mark;
    else if (mark === '{') brackets = `}${brackets}`;
    else if (mark === '[') brackets = `]${brackets}`;
    else if (mark === '}' || mark === ']') brackets = brackets.slice(1);
    i += mark.length;
  }
  return { ending: quote + brackets, escaping: i > written.length };
}

/** What was cut off, with every string, list and object it left open closed, however deep. */
function closed(written: string): unknown {
  const { ending, escaping } = closers(written);
  return readJson((escaping ? written.slice(0, -1) : written) + ending);
}

interface Found {
  start: number;
  end: number;
  call: WrittenCall;
  /** The bracket or fence around it has not closed yet. */
  open: boolean;
}

/** Languages a model puts a real call in. In any other it is code the model is showing. */
const CALL_FENCES = ['', 'json', 'tool', 'tools', 'tool_code', 'tool_call', 'tool_use', 'function_call'];
const inProgram = ({ language }: Code): boolean => language !== undefined && !CALL_FENCES.includes(language);

/** Where the words so far end: inside a block of code, inside an answer's own JSON, or in plain words. */
interface Code {
  /** The language of the block that is open. */
  language?: string;
  /** The line still being written. */
  line: string;
  /** Any words at all so far. A call that gives only a tool's name has to be the whole reply. */
  said?: boolean;
  /** An object of the answer's own that is still open. Nothing in it is a call. */
  object?: OpenObject;
}
interface OpenObject {
  depth: number;
  quoted: boolean;
  /** It ends on a backslash, so the next letter is part of the value. */
  escaping?: boolean;
}

/** Follows an object of the answer's own to its end. `at`: where it ends, or the length while it is open. */
function objectAfter(open: OpenObject, text: string): { at: number; object?: OpenObject } {
  let { depth, quoted } = open;
  let i = open.escaping ? 1 : 0;
  for (; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return { at: i + 1 };
  }
  return { at: text.length, object: { depth, quoted, escaping: i > text.length } };
}

/** Where the words outside the answer's own open object start. */
const outside = (code: Code, text: string): number => (code.object ? objectAfter(code.object, text).at : 0);

/** The object still open after `text`, which has been passed on as words. */
function openAfter(code: Code, text: string): OpenObject | undefined {
  let at = 0;
  let object = code.object;
  for (;;) {
    if (object) {
      const next = objectAfter(object, text.slice(at));
      if (next.object) return next.object;
      at += next.at;
    }
    const start = text.slice(at).search(/\{\s*"/);
    if (start < 0) return undefined;
    at += start;
    object = { depth: 0, quoted: false };
  }
}

function codeAfter(code: Code, text: string): Code {
  let { language } = code;
  const { line } = code;
  const lines = (line + text).split('\n');
  const last = lines.pop() ?? '';
  for (const one of lines) {
    const fence = /^\s*```+\s*(\w*)/.exec(one);
    if (fence) language = language === undefined ? fence[1].toLowerCase() : undefined;
  }
  return { language, line: last, said: code.said || /\S/.test(text), object: openAfter(code, text) };
}

/** Whether the words so far end inside `code` in the middle of a line. */
const inBackticks = ({ language, line }: Code): boolean => language === undefined && line.split('`').length % 2 === 0;

/** A call written with no tag at all: bare JSON, fenced JSON, or `name({…})`. Any answer can look like this, so it
 *  counts only when it names a tool that was offered and is nothing but a call. */
function untagged(text: string, offered: Tools, code: Code, whole: boolean, cut = false): Found | undefined {
  let from = nextObject(text, outside(code, text));
  while (from >= 0) {
    const end = objectEnd(text, from);
    if (end < 0 && (!whole || cut)) return undefined;
    const found = untaggedAt(text, from, end, offered, code);
    if (found || end < 0) return found;
    from = nextObject(text, end);
  }
  return undefined;
}

/** Gemma's `call:name` in front of its object, with the tag around it left out. */
const CALLED = /\bcall:([\w.:/-]+)\s*$/;
/** The same, still being written. */
const CALLING = /\b(?:c|ca|cal|call|call:[\w.:/-]*\s*)$/;

/** The call an object with no tag is, or undefined when it is anything else. `alone`: only as the whole reply. */
function untaggedCall(text: string, from: number, read: Record<string, unknown>, offered: Tools, code: Code) {
  const given = JSON.stringify(read);
  const before = text.slice(0, from);
  const name = text[from - 1] === '(' ? nameBefore(before) : undefined;
  if (inProgram(codeAfter(code, before))) return undefined;
  if (name) {
    // In code any function can be called `name({…})`, so there the name has to be exact.
    if (!offered.includes(name)) return undefined;
    return { call: { name, arguments: given }, start: from - name.length - 1, named: true, alone: false };
  }
  const gemma = CALLED.exec(before);
  const bare = !gemma && onlyNames(read);
  if (!gemma && !bare && (!givesArguments(read) || describesTool(read))) return undefined;
  const call = gemma ? { name: gemma[1], arguments: given } : callOf(read);
  // Data has names too: `{"name": "Google"}` in a list is no search.
  if (!call || !(bare ? offered.includes(call.name) : offeredTool(call.name, offered))) return undefined;
  return { call, start: gemma?.index ?? from, named: false, alone: bare };
}

/** What is left after the marks that close a call, and whether one of them is still to come. */
function afterClosers(rest: string, closers: readonly string[]): { left: string; open: boolean } {
  let left = rest;
  for (const closer of closers) {
    const next = left.trimStart();
    if (!next.startsWith(closer)) return { left, open: closer.startsWith(next) };
    left = next.slice(closer.length);
  }
  return { left, open: false };
}

function untaggedAt(text: string, from: number, end: number, offered: Tools, code: Code): Found | undefined {
  const written = end < 0 ? text.slice(from) : text.slice(from, end);
  const read = readJson(written) ?? (end < 0 ? closed(written) : undefined);
  const found = isObject(read) ? untaggedCall(text, from, read, offered, code) : undefined;
  if (!found) return undefined;
  const before = text.slice(0, found.start);
  // In the middle of a sentence `code` is an example. A model that means it writes nothing else.
  const ticked = inBackticks(codeAfter(code, before));
  const ticks = (ticked ? /`\s*$/ : /```\w*\s*$/).exec(before);
  const mark = ticked ? '`' : '```';
  const start = ticks ? ticks.index : found.start;
  const { left, open } = afterClosers(end < 0 ? '' : text.slice(end), [
    ...(found.named ? [')'] : []),
    ...(ticks ? [mark] : [])
  ]);
  const alone = found.alone || ticked;
  if (alone && (code.said || /\S/.test(text.slice(0, start)) || (!open && /\S/.test(left)))) return undefined;
  // One that has to be the whole reply waits for the end of it.
  return { start, end: text.length - left.length, call: found.call, open: open || alone };
}

/** The first keys of a call. An object that starts any other way is an answer, and streams as it comes. */
const FIRST_KEYS = ['name', 'tool', 'function', 'type', 'id', 'arguments', 'parameters', 'args'];

/** Whether an object still being written may yet be a call. Once it names something else it is an answer. */
function mayCall(object: string, offered: Tools): boolean {
  // A call's id is a word such as `call_1`. An answer's own is often a number, or anything else.
  if (/^\{\s*["“]?id["”]?\s*:\s*[^\s"“]/.test(object)) return false;
  const first = /^\{\s*["“]?(name|tool|function|type|id)["”]?\s*:\s*["“]([^"”]*)["”]/.exec(object);
  if (!first) return true;
  if (first[1] === 'id') return /^(?:call|tool|fc)/i.test(first[2]);
  if (first[1] === 'type') return /^(?:function|tool)/i.test(first[2]);
  return offeredTool(first[2].trim(), offered) !== undefined;
}

/** The same place, or where the backticks right in front of it start: they belong to the call. */
function withTicks(text: string, at: number): number {
  const ticks = /`(?:``\w*)?\s*$/.exec(text.slice(0, at));
  return ticks ? ticks.index : at;
}

/** Where an untagged call may have started and not finished yet, or -1. `inWord`: the text goes on from a word that is
 *  already shown, so its first letters start no tool's name. */
function openCall(text: string, offered: Tools, code: Code, inWord: boolean): number {
  if (!offered.length) return -1;
  const found = untagged(text, offered, code, false);
  if (found?.open) return found.start;
  const start = outside(code, text);
  if (code.object && start === text.length) return -1;
  let from = nextObject(text, start);
  let end = objectEnd(text, from);
  while (end >= 0) {
    from = nextObject(text, end);
    end = objectEnd(text, from);
  }
  const before = from < 0 ? text : text.slice(0, from);
  if (from >= 0) {
    if (inProgram(codeAfter(code, before))) return -1;
    const key = text
      .slice(from + 1)
      .trimStart()
      .replace(/^["“]/, '');
    const name = before.endsWith('(') ? nameBefore(before) : undefined;
    if (name && offered.includes(name)) return withTicks(text, from - name.length - 1);
    const called = CALLED.exec(before);
    if (called && offeredTool(called[1], offered)) return withTicks(text, called.index);
    if (!FIRST_KEYS.some(first => first.startsWith(key) || new RegExp(`^${first}\\W`).test(key))) return -1;
    if (!mayCall(text.slice(from), offered)) return -1;
    return withTicks(text, from);
  }
  const fence = text.search(/`{1,3}(?:j|js|jso|json)?\s*$/);
  if (fence >= 0) return fence;
  const calling = CALLING.exec(text);
  if (calling && !(inWord && calling.index === 0)) return withTicks(text, calling.index);
  const word = text.endsWith('(') ? text.slice(0, -1) : text;
  const name = lastName(word);
  if (inWord && name === word) return -1;
  const growing = name && offered.some(one => (word === text ? one.startsWith(name) : one === name));
  return growing ? withTicks(text, word.length - name.length) : -1;
}

/** Opening tags, as far as one cut off in the middle can be told from words. */
const TAGS = ['<tool_call', '<mcp_tool_call', '<|tool_call', '<function=', '<invoke name='];

/** The name an object cut off in the middle gives first. `ended`: all of it was written. `sure`: arguments follow. */
function nameGiven(object: string): { name: string; ended: boolean; sure: boolean } | undefined {
  const quoted = object.replace(/[“”]/g, '"').replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":');
  const words = quoted.split('"').filter((_, at) => at % 2 === 1);
  let at = words[0] === 'type' ? 2 : 0;
  if (words[at] === 'function' && words[at + 1] === 'name') at++;
  const name = words[at + 1];
  if (!name || !['name', 'tool', 'function'].includes(words[at])) return undefined;
  const ended = quoted.split('"').length > 2 * (at + 1) + 2;
  return { name, ended, sure: /^(?:arg|param)/.test(words[at + 2] ?? '') };
}

/** Where a call that was cut off before it could be read starts, or the length. It is no words for a person. One that
 *  may as well be an answer's own (`{"na`, `a <`) stays. */
function halfCall(text: string, offered: Tools, code: Code): number {
  const tag = halfTag(text);
  if (tag >= 0 && text.length - tag > 3 && TAGS.some(one => one.startsWith(text.slice(tag)))) return tag;
  const start = openCall(text, offered, code, false);
  if (start < 0) return text.length;
  const at = codeAfter(code, text.slice(0, start));
  const written = text.slice(start).replace(/^`(?:``\w*)?\s*/, '');
  if (at.said && written !== text.slice(start) && !text.startsWith('```', start)) return text.length;
  const brace = written.indexOf('{');
  const given =
    brace > 0 ? { name: nameBefore(written.slice(0, brace)) ?? '', ended: true, sure: true } : nameGiven(written);
  if (!given) return text.length;
  const { name, ended, sure } = given;
  if (!ended) return offered.some(one => one.startsWith(name)) ? start : text.length;
  return offered.includes(name) || (sure && offeredTool(name, offered)) ? start : text.length;
}

/** The tools a reply may call, by name. None (`[]`) hides calls without making any: the last turn of a conversation
 *  that used tools often still writes one. Left out, the words are passed on as they are. */
export type Tools = readonly string[];
export type Offered = Tools | undefined;

/** Read a whole reply: the calls in it, and the words that are left. `cut`: the model ran out of room. */
export function readToolRequests(reply: string, offered: Offered, cut = false): ReadReply {
  const reader = new ToolRequestReader(offered);
  const text = reader.add(reply);
  const last = reader.end(cut);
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
  /** Whether what was passed on ends inside a block of code. */
  private code: Code = { line: '' };
  private readonly calls: WrittenCall[] = [];
  /** Of those, the ones written without a tag. */
  private readonly bare = new Set<WrittenCall>();
  private readonly offered: Tools;
  private readonly reads: boolean;
  /** Whether a call has been read, so a closing tag after it closes nothing. */
  private read = false;

  constructor(offered: Offered) {
    this.reads = offered !== undefined;
    this.offered = offered ?? [];
  }

  add(piece: string): string {
    if (!this.reads) return piece;
    this.held += piece;
    const out = this.take(false);
    if (out) this.shown = out.slice(-1);
    return out;
  }

  /** `cut`: the model ran out of room, so a call it was still writing is not finished for it. */
  end(cut = false): ReadReply {
    return { text: this.take(true, cut), calls: this.calls };
  }

  private take(whole: boolean, cut = false): string {
    let out = '';
    for (;;) {
      const block = firstBlock(this.held);
      if (!block) break;
      const call = startsCall(this.held, block, whole);
      if (call === false) {
        out += this.pass(this.words(this.held.slice(0, block.after), true));
        this.held = this.held.slice(block.after);
        continue;
      }
      const rest = this.held.slice(block.inside);
      const close = closing(rest, block.close);
      if ((!close || close.broken) && !whole) {
        out += this.pass(this.words(this.held.slice(0, block.start)));
        this.held = this.held.slice(block.start);
        return out;
      }
      out += this.pass(this.words(this.held.slice(0, block.start), true));
      const open = close ? close.broken : cut;
      this.keep(cutOffCalls(callsIn(close ? rest.slice(0, close.at) : rest, open), open), true);
      this.held = close ? rest.slice(close.end) : '';
    }
    if (whole) {
      const last = this.words(this.held, true, cut);
      out += this.pass(cut ? last.slice(0, halfCall(last, this.offered, this.code)) : last);
      this.held = '';
      return out;
    }
    // Finished calls go first, so the fence that closes one is not taken for the start of another.
    this.held = this.words(this.held);
    const waits = [
      halfTag(this.held),
      openCall(this.held, this.offered, this.code, /\w$/.test(out || this.shown))
    ].filter(at => at >= 0);
    const safe = Math.min(this.held.length, ...waits);
    out += this.pass(this.held.slice(0, safe));
    this.held = this.held.slice(safe);
    return out;
  }

  private pass(text: string): string {
    this.code = codeAfter(this.code, text);
    return text;
  }

  /** Words with any untagged call and any stray closing tag taken out. */
  private words(text: string, whole = false, cut = false): string {
    let out = '';
    let left = text;
    let code = this.code;
    for (;;) {
      const found = untagged(left, this.offered, code, whole, cut);
      if (!found || (found.open && !whole)) break;
      const before = left.slice(0, found.start);
      out += this.withoutStrays(before);
      code = codeAfter(code, before);
      left = left.slice(found.end);
      this.keep([found.call], false);
    }
    return out + this.withoutStrays(left);
  }

  /** A closing tag after a call closes nothing. Before one it can be a word of an answer that explains it. */
  private withoutStrays(text: string): string {
    return text.replace(this.read || !this.offered.length ? STRAY : SURE_STRAY, '');
  }

  /** Some models write the same call twice, bare and then in a tag. It is one request. Two in tags are two. */
  private keep(found: readonly WrittenCall[], tagged: boolean): void {
    this.read = true;
    if (!this.offered.length) return;
    for (const { name, arguments: given } of found) {
      const call = { name: resolveToolName(name, this.offered), arguments: given };
      const again = (one: WrittenCall): boolean =>
        one.name === call.name && one.arguments === call.arguments && !(tagged && !this.bare.has(one));
      if (this.calls.some(again)) continue;
      this.calls.push(call);
      if (!tagged) this.bare.add(call);
    }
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
    const cut = wasCutOff(choice.finish_reason);
    const read = readToolRequests(message.content, offered, cut);
    if (!read.calls.length) return { ...choice, message: { ...message, content: read.text } };
    return {
      ...choice,
      message: { ...message, content: read.text || null, tool_calls: sentCalls(read.calls) },
      finish_reason: cut ? choice.finish_reason : 'tool_calls'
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
    const choices = [...new Set([...this.thoughts.keys(), ...this.readers.keys()])].flatMap(index => {
      const thought = this.endThought(index);
      const text = this.readers.get(index)?.end().text;
      const delta = { ...(thought ? { reasoning_content: thought } : {}), ...(text ? { content: text } : {}) };
      return thought || text ? [{ index, delta, finish_reason: null }] : [];
    });
    return this.last && choices.length ? { ...this.last, choices } : undefined;
  }

  private choice(choice: Record<string, unknown>): Record<string, unknown> {
    const { index } = choice;
    const done = typeof choice.finish_reason === 'string';
    const delta = this.thought(index, isObject(choice.delta) ? choice.delta : {}, done);
    if (callsOf(delta)) this.native.add(index);
    const reader = this.readers.get(index) ?? new ToolRequestReader(this.offered);
    this.readers.set(index, reader);
    const said = typeof delta.content === 'string' ? reader.add(delta.content) : '';
    const cut = choice.finish_reason === 'length';
    const end = done ? reader.end(cut) : undefined;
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
      ...(calls.length && !cut ? { finish_reason: 'tool_calls' } : {})
    };
  }

  /** Thinking is over when the answer starts or the reply ends: what it held was words. */
  private thought(index: unknown, delta: Record<string, unknown>, done: boolean): Record<string, unknown> {
    const { reasoning_content: words, content } = delta;
    let shown = '';
    if (typeof words === 'string') {
      const reader = this.thoughts.get(index) ?? new ToolRequestReader([]);
      this.thoughts.set(index, reader);
      shown = reader.add(words);
    }
    if (done || (typeof content === 'string' && content)) shown += this.endThought(index);
    return typeof words === 'string' || shown ? { ...delta, reasoning_content: shown } : delta;
  }

  private endThought(index: unknown): string {
    const text = this.thoughts.get(index)?.end().text ?? '';
    this.thoughts.delete(index);
    return text;
  }
}
