// How long a chat can get on a model that is not a GGUF: an MLX folder or a LiteRT file. A GGUF says it in its own header
// (gguf-file.ts).
import fs from 'node:fs';
import path from 'node:path';

/** What litert-server gives a model when no context is asked for. */
export const LITERT_CONTEXT = 4096;

/** The most tokens the model was made for, from its folder or file. Left out when it does not say. */
export function modelContext(at: string): number | undefined {
  if (at.endsWith('.litertlm')) {
    // A LiteRT file is built for one size, and its name often says which.
    const built = /(?:ekv|ctx|_h|_c)(\d{4,6})(?=[-_.])/i.exec(path.basename(at))?.[1];
    return built ? Number(built) : LITERT_CONTEXT;
  }
  try {
    const config = JSON.parse(fs.readFileSync(path.join(at, 'config.json'), 'utf8')) as Record<string, unknown>;
    const { max_position_embeddings: most } = (config.text_config ?? config) as Record<string, unknown>;
    return typeof most === 'number' && most > 0 ? most : undefined;
  } catch {
    return undefined;
  }
}
