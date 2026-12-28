// Server-sent events, read with nothing but fetch's ReadableStream and TextDecoder, so it runs the same in
// Node, Deno, Bun, Electron and the browser.
import { errorFrom } from './errors';
import type { ChatChunk, RanOn } from './types';

/** Every `data:` payload in an SSE body, until `[DONE]` or the end. */
export async function* sseData(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = nextBoundary(buffer)) >= 0) {
        const event = buffer.slice(0, cut);
        buffer = buffer.slice(cut).replace(/^(\r?\n){1,2}/, '');
        const data = dataOf(event);
        if (data === undefined) continue;
        if (data === '[DONE]') return;
        yield data;
      }
    }
    buffer += decoder.decode();
    const data = dataOf(buffer);
    if (data !== undefined && data !== '[DONE]') yield data;
  } finally {
    reader.releaseLock();
    await body.cancel().catch(() => undefined);
  }
}

function nextBoundary(text: string): number {
  const a = text.indexOf('\n\n');
  const b = text.indexOf('\r\n\r\n');
  if (a < 0) return b;
  if (b < 0) return a;
  return Math.min(a, b);
}

function dataOf(event: string): string | undefined {
  const lines = event.split(/\r?\n/).filter(line => line.startsWith('data:'));
  if (!lines.length) return undefined;
  return lines.map(line => line.slice(line.startsWith('data: ') ? 6 : 5)).join('\n');
}

/**
 * A streamed chat. Iterate it for each chunk, or read `textStream` for just the words. Once it ends,
 * `ranOn` says where the whole reply ran and `text` holds everything it said.
 */
export class ChatStream implements AsyncIterable<ChatChunk> {
  /** Where the reply ran, filled in from the last frame. */
  ranOn: RanOn | undefined;
  /** Everything said so far. */
  text = '';
  /** The model's thinking so far, for a reasoning model. */
  reasoning = '';
  private started = false;

  constructor(
    private readonly body: ReadableStream<Uint8Array>,
    private readonly headerRanOn: RanOn | undefined,
    private readonly signal?: AbortSignal
  ) {
    this.ranOn = headerRanOn;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<ChatChunk> {
    if (this.started) throw new Error('A stream can be read once.');
    this.started = true;
    for await (const data of sseData(this.body, this.signal)) {
      let chunk: ChatChunk & { error?: unknown };
      try {
        chunk = JSON.parse(data) as ChatChunk & { error?: unknown };
      } catch {
        continue;
      }
      if (chunk.error) throw errorFrom(500, chunk);
      if (chunk.ran_on) this.ranOn = chunk.ran_on;
      for (const choice of chunk.choices) {
        this.text += choice.delta?.content ?? '';
        this.reasoning += choice.delta?.reasoning_content ?? '';
      }
      yield chunk;
    }
  }

  /** Just the words, as they come. */
  async *textStream(): AsyncGenerator<string> {
    for await (const chunk of this) {
      const words = chunk.choices?.[0]?.delta?.content;
      if (words) yield words;
    }
  }

  /** Read to the end and return everything it said, with where it ran. */
  async final(): Promise<{ text: string; ran_on: RanOn | undefined }> {
    if (!this.started) {
      const reader = this[Symbol.asyncIterator]();
      while (!(await reader.next()).done) {
        // Reading to the end fills in text and ranOn.
      }
    }
    return { text: this.text, ran_on: this.ranOn };
  }
}
