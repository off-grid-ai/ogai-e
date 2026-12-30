import { addNativeLogListener, toggleNativeLog } from '@ogai/llama.rn';

/**
 * llama.cpp's own log. The engine answers every refused load with "Failed to load model"; the cause (a missing
 * tensor, an unknown architecture, no memory) is only in its log, so a failed load carries the last lines of it.
 */
const KEPT_LINES = 40;
/** Written once per word while a tool call may still start. They quote the reply, so they never leave the engine. */
const PER_WORD = /Grammar (?:still awaiting trigger|triggered) /;
/** llama.cpp quotes prompt and reply text in backticks. The line stays, the text does not. */
const QUOTED_TEXT = /`[^`]*`/g;

const recent: string[] = [];
const listeners = new Set<(level: string, line: string) => void>();
let started = false;

export function startEngineLog(): void {
  if (started) return;
  started = true;
  try {
    Promise.resolve(toggleNativeLog(true)).catch(() => {});
    addNativeLogListener((level, text) => {
      const line = (text || '').trim();
      if (!line || PER_WORD.test(line)) return;
      const severity = (level || 'info').trim();
      const kept = line.replace(QUOTED_TEXT, '`…`');
      recent.push(`${severity}: ${kept}`);
      if (recent.length > KEPT_LINES) recent.shift();
      for (const listener of listeners) listener(severity, kept);
    });
  } catch {
    // An engine without a log still loads; a failure then only says less.
  }
}

/** Listen to the engine's log, for your own debug log. It never carries prompt or reply text. */
export function onEngineLog(listener: (level: string, line: string) => void): () => void {
  startEngineLog();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function forgetEngineLog(): void {
  recent.length = 0;
}

export function recentEngineLog(): string {
  return recent.join('\n');
}
