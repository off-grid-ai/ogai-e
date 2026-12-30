// Off Grid AI's own model packs: a folder whose manifest.json names its engine and its files. Their weights are in
// formats llama.cpp can't read, so no engine here is tried on them, and the person is told what is missing.
import fs from 'node:fs';
import path from 'node:path';

/** Whether this model file is part of one of our packs. */
export function inOwnPack(file: string): boolean {
  try {
    const { engine, files } = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'manifest.json'), 'utf8')) as {
      engine?: unknown;
      files?: { trunk?: unknown };
    };
    return typeof engine === 'string' && typeof files?.trunk === 'string';
  } catch {
    return false;
  }
}
