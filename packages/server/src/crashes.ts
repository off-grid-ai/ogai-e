// Notices a model whose engine died. Lemonade drops it from its list without a word, so the list is read every second
// while someone is listening, and what went missing without being unloaded is a crash.
import { loadFailure } from '@ogai/router';
import type { StoppedModel } from '@ogai/router';
import type { ModelLoader } from './loader.js';

const EVERY_MS = 1_000;

export class CrashWatch {
  private readonly listeners = new Set<(stopped: StoppedModel) => void>();
  private timer?: NodeJS.Timeout;
  private here = new Set<string>();
  /** Models someone is loading or freeing right now: they come and go on purpose. */
  private readonly moving = new Map<string, number>();
  private written?: () => string;

  constructor(
    private readonly loader: ModelLoader,
    /** Marks the engines' log; the function it returns reads what was written since. */
    private readonly watchLog: () => (() => string) | undefined
  ) {}

  /** Call `listener` for every model that stops on its own. Returns how to stop listening. */
  listen(listener: (stopped: StoppedModel) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.next(0);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      clearTimeout(this.timer);
      this.here.clear();
      this.written = undefined;
    };
  }

  /** A model that was just loaded. Its end is noticed from now on, also when it comes before the first look. */
  loaded(model: string): void {
    this.written ??= this.watchLog();
    this.here.add(model);
  }

  /** Do `work`, which takes these models out of memory or puts them there. */
  async whileMoving<T>(models: string[], work: () => Promise<T>): Promise<T> {
    for (const model of models) this.moving.set(model, (this.moving.get(model) ?? 0) + 1);
    try {
      return await work();
    } finally {
      for (const model of models) {
        this.here.delete(model);
        const left = this.moving.get(model)! - 1;
        if (left) this.moving.set(model, left);
        else this.moving.delete(model);
      }
    }
  }

  private next(wait = EVERY_MS): void {
    this.timer = setTimeout(() => {
      this.look()
        // Engines that don't answer now are asked again; their own end is the server's to report.
        .catch(() => undefined)
        .finally(() => this.listeners.size && this.next());
    }, wait);
    this.timer.unref();
  }

  private async look(): Promise<void> {
    const written = this.written;
    const now = new Set(await this.loader.names());
    // Marked after the list is read, so a line about the next change is never skipped.
    this.written = this.watchLog();
    const before = [...this.here];
    const log = written?.() ?? '';
    for (const model of before) {
      if (now.has(model) || this.moving.has(model) || madeRoom(log, model)) continue;
      const cause = loadFailure(log);
      const { reason = 'The engine stopped unexpectedly.', code, facts } = cause ?? {};
      const stopped = { model, reason, code, facts };
      for (const listener of this.listeners) listener(stopped);
    }
    this.here = now;
  }
}

/** Lemonade says so when it takes a model out of memory itself, to make room or because nobody used it. */
function madeRoom(log: string, model: string): boolean {
  return log.split('\n').some(line => /evict|unload/i.test(line) && line.includes(model));
}
