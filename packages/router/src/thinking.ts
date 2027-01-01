// A model's thinking: how a model is asked for it, and how it is told from the answer.

/** What a model's chat template reads to turn thinking on or off. */
export type ThinkingDialect =
  /** `enable_thinking`. Qwen, Gemma and friends. */
  | 'enable-thinking'
  /** A `reasoning_strength` word, written into the system prompt. */
  | 'reasoning-strength'
  /** Nothing we know of, so nothing is sent: a switch the template can't read does nothing. */
  | 'none';

/** Read from the variable the template branches on, never from the model's name. */
export function detectThinkingDialect(template: string | null | undefined): ThinkingDialect {
  if (template?.includes('enable_thinking')) return 'enable-thinking';
  if (template?.includes('reasoning_strength')) return 'reasoning-strength';
  return 'none';
}

export interface ThinkingRequest {
  chat_template_kwargs?: Record<string, unknown>;
  reasoning_format?: string;
}

/** The part of a chat request that turns thinking on or off for this model. */
export function thinkingRequest(dialect: ThinkingDialect, on: boolean): ThinkingRequest {
  if (dialect === 'enable-thinking')
    return {
      chat_template_kwargs: { enable_thinking: on },
      // Has the engine send the thinking apart from the answer.
      ...(on ? { reasoning_format: 'deepseek' } : {})
    };
  // No `reasoning_format`: that reader looks for tags this kind of model never writes.
  if (dialect === 'reasoning-strength') return { chat_template_kwargs: { reasoning_strength: on ? 'high' : 'none' } };
  return {};
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/** Whether a request asks for thinking with `enable_thinking`, or undefined when it says nothing. */
export function requestedThinking(body: Record<string, unknown>): boolean | undefined {
  const asked = record(body.chat_template_kwargs)?.enable_thinking;
  return typeof asked === 'boolean' ? asked : undefined;
}

/** The same in any form a client sends: `enable_thinking`, Ollama's `think`, OpenAI's `reasoning_effort` and
 *  OpenRouter's `reasoning`. */
export function clientThinking(body: Record<string, unknown>): boolean | undefined {
  const asked = requestedThinking(body);
  if (asked !== undefined) return asked;
  if (typeof body.think === 'boolean') return body.think;
  if (typeof body.reasoning_effort === 'string') return body.reasoning_effort !== 'none';
  const reasoning = record(body.reasoning);
  if (typeof reasoning?.enabled === 'boolean') return reasoning.enabled;
  return typeof reasoning?.effort === 'string' ? reasoning.effort !== 'none' : undefined;
}

const TAG = { open: '<think>', close: '</think>' };

/** The marks each kind of model writes its thinking between. The longest opener first, where two start the same. */
export const THINKING_MARKS: readonly { open: string; close: string }[] = [
  { open: '<|channel|>analysis<|message|>', close: '<|channel|>final<|message|>' },
  { open: '<|channel>thought', close: '<channel|>' },
  // K2 Horizon spells the tags with its own prefix.
  { open: '<ifm|think>', close: '</ifm|think>' },
  TAG
];

/** Whether a model thinks at all, by its template: it has a switch, or it writes the marks. */
export function templateThinks(template: string | null | undefined): boolean {
  if (!template) return false;
  if (detectThinkingDialect(template) !== 'none') return true;
  const written = template.toLowerCase();
  return ['<think>', '<ifm|think>', '<|channel>thought', '<|channel|>analysis'].some(mark => written.includes(mark));
}

export interface ReplyPart {
  text: string;
  thinking: boolean;
}

/** Marks are found in capitals too. Only plain letters change, so every place in the text stays where it was. */
const plain = (text: string): string => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

/** How much of the end of `text` may be the start of one of `marks`. */
function startedMark(text: string, marks: readonly string[]): number {
  for (let size = Math.min(text.length, Math.max(...marks.map(mark => mark.length)) - 1); size > 0; size--)
    if (marks.some(mark => mark.startsWith(text.slice(-size)))) return size;
  return 0;
}

/** Takes out `<think>` and `</think>` marks left over in words already told apart. Only for what is shown. */
export class StrayMarks {
  private held = '';

  add(piece: string): string {
    this.held = (this.held + piece).replace(/<\/?think>/gi, '');
    const safe = this.held.length - startedMark(this.held.toLowerCase(), [TAG.open, TAG.close]);
    const shown = this.held.slice(0, safe);
    this.held = this.held.slice(safe);
    return shown;
  }

  /** What was held and turned out to be words. */
  end(): string {
    const shown = this.held;
    this.held = '';
    return shown;
  }
}

/** Tells the thinking from the answer in a reply that arrives in pieces. A mark split over two pieces is held until
 *  the rest of it comes. */
export class ThinkingReader {
  private held = '';
  private close: string | undefined;
  /** The one line break after an opening mark belongs to the mark. */
  private entering = false;
  private started = false;
  private openedByPrompt = false;
  private unclosed = '';
  private said = '';

  /** The prompt already opened the thinking, so the reply starts inside it. Only before the first piece. */
  startInside(close = TAG.close): void {
    if (this.started) return;
    this.close = close;
    this.openedByPrompt = true;
  }

  /** The server sends the thinking on its own, so what is left is the answer. */
  leave(): void {
    if (!this.openedByPrompt) return;
    this.close = undefined;
    this.openedByPrompt = false;
  }

  add(piece: string): ReplyPart[] {
    if (!piece) return [];
    this.started = true;
    this.held += piece;
    const parts: ReplyPart[] = [];
    while (this.held) {
      if (this.entering) {
        if (this.held.startsWith('\n')) this.held = this.held.slice(1);
        this.entering = false;
      }
      const found = this.nextMark();
      if (!found) {
        const marks = this.close ? [this.close] : THINKING_MARKS.map(({ open }) => open);
        const safe = this.held.length - startedMark(plain(this.held), marks);
        this.give(parts, this.held.slice(0, safe));
        this.held = this.held.slice(safe);
        break;
      }
      this.give(parts, this.held.slice(0, found.at));
      this.held = this.held.slice(found.at + found.length);
      if (this.close) this.openedByPrompt = false;
      this.close = found.close;
      this.entering = found.close !== undefined;
    }
    return parts;
  }

  /** Anything held that turned out not to be a mark. Call once, after the last piece. */
  end(): ReplyPart[] {
    const parts: ReplyPart[] = [];
    this.give(parts, this.held);
    this.held = '';
    return parts;
  }

  /** The answer so far. A model whose prompt opened the thinking, and that never closed it, answered without
   *  thinking: its words are the answer. */
  get answer(): string {
    return this.openedByPrompt && !this.said ? this.unclosed : this.said;
  }

  get isThinking(): boolean {
    return this.close !== undefined;
  }

  private nextMark(): { at: number; length: number; close: string | undefined } | undefined {
    const held = plain(this.held);
    if (this.close) {
      const at = held.indexOf(this.close);
      return at < 0 ? undefined : { at, length: this.close.length, close: undefined };
    }
    return THINKING_MARKS.map(({ open, close }) => ({ at: held.indexOf(open), length: open.length, close }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at)[0];
  }

  private give(parts: ReplyPart[], text: string): void {
    if (!text) return;
    const thinking = this.close !== undefined;
    if (!thinking) this.said += text;
    else if (this.openedByPrompt) this.unclosed += text;
    parts.push({ text, thinking });
  }
}

/** The answer in a whole reply. Empty when the reply ends inside its thinking: nothing was decided yet. */
export function withoutThinking(reply: string): string {
  const reader = new ThinkingReader();
  const written = plain(reply);
  const inside = THINKING_MARKS.find(({ open, close }) => {
    const end = written.indexOf(close);
    return end >= 0 && !written.slice(0, end).includes(open);
  });
  if (inside) reader.startInside(inside.close);
  reader.add(reply);
  reader.end();
  return reader.isThinking ? '' : reader.answer.trim();
}
