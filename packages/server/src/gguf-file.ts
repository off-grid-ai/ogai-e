// What a GGUF file on this computer says of itself. Each version of a file is read once: apps ask about every model each
// time they list them. Nothing here throws: a file that can't be read has nothing to say.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { GGUF_HEADER_BYTES, isGguf, readGgufHeader, unknownTensorType, type GgufHeader } from '@ogai/router';

/** A header, with its thousands of tensors boiled down to the one thing asked of them. */
type Facts = Omit<GgufHeader, 'tensors'> & { unknownType?: number };

const known = new Map<string, { version: string; facts: Facts | null }>();
const vocabularies = new WeakMap<Facts, string>();

/** Runs `use` with a way to read parts of a file. */
function reading<T>(file: string, use: (read: (at: number, length: number) => Buffer, size: number) => T): T {
  const fd = fs.openSync(file, 'r');
  try {
    return use((at, length) => {
      const bytes = Buffer.alloc(length);
      return bytes.subarray(0, fs.readSync(fd, bytes, 0, length, at));
    }, fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
}

/** A file's first bytes: enough for what sizes its memory. */
export const ggufStart = (file: string): Uint8Array =>
  reading(file, (read, size) => read(0, Math.min(GGUF_HEADER_BYTES, size)));

function factsOf(file: string): Facts | null {
  try {
    const { size, mtimeMs } = fs.statSync(file);
    const version = `${size} ${mtimeMs}`;
    const before = known.get(file);
    if (before?.version === version) return before.facts;
    const header = reading(file, read => readGgufHeader({ size, read }));
    let facts: Facts | null = null;
    if (header) {
      const { tensors = [], ...rest } = header;
      facts = { ...rest, unknownType: unknownTensorType(tensors.map(({ type }) => type)) };
    }
    known.set(file, { version, facts });
    return facts;
  } catch {
    return null;
  }
}

/** A number its header gives under the model's own architecture. */
function number(facts: Facts | null, key: string): number | undefined {
  const value = facts?.values.get(`${facts.values.get('general.architecture')}.${key}`);
  return typeof value === 'number' ? value : undefined;
}

/** Whether a file is a GGUF at all: one that was cut short, or is something else, would stop the engine. */
export function isGgufFile(file: string): boolean {
  try {
    return reading(file, (read, size) => isGguf(size, read(0, 4)));
  } catch {
    return false;
  }
}

/** What kind of model it says it is (`qwen35`, `sdxl`...). */
export function ggufArchitecture(file: string): string | null {
  const architecture = factsOf(file)?.values.get('general.architecture');
  return typeof architecture === 'string' ? architecture : null;
}

/** The longest conversation the model was trained on, in tokens. Only language models say one. */
export const ggufContextLength = (file: string): number | null => number(factsOf(file), 'context_length') || null;

/** Whether the model can write several tokens at once. `size`: what the file has to weigh to count. */
export function ggufHasMtpHead(file: string, size?: number): boolean {
  if (size !== undefined && fs.statSync(file, { throwIfNoEntry: false })?.size !== size) return false;
  return (number(factsOf(file), 'nextn_predict_layers') ?? 0) > 0;
}

/** How the model wants a conversation laid out. Null when the file doesn't say: unknown, which is not "none". */
export const ggufChatTemplate = (file: string): string | null => factsOf(file)?.template ?? null;

/** A tensor type in the file that our engine can't load: the model was made for another one. Null when it can load them
 *  all, or when the file is cut short, which is a damaged file instead. */
export const ggufUnknownType = (file: string): number | null => factsOf(file)?.unknownType ?? null;

/** What decides whether one model can draft for another. */
export interface DraftIdentity {
  architecture: string;
  /** Fingerprint of the exact token list: both need the same one. */
  vocabulary: string;
  /** The hidden size a draft head reads from its target; a model's own otherwise. */
  targetHiddenSize?: number;
}

/** A file's draft identity. Null when its header doesn't have it all. */
export function ggufDraftIdentity(file: string): DraftIdentity | null {
  const facts = factsOf(file);
  const architecture = ggufArchitecture(file);
  if (!facts?.tokens || !architecture) return null;
  let vocabulary = vocabularies.get(facts);
  if (!vocabulary) {
    const { at, length } = facts.tokens;
    try {
      vocabulary = reading(file, read => createHash('sha256').update(read(at, length)).digest('hex'));
    } catch {
      return null;
    }
    vocabularies.set(facts, vocabulary);
  }
  const targetHiddenSize = number(facts, 'target_hidden_size') ?? number(facts, 'embedding_length');
  return { architecture, vocabulary, ...(targetHiddenSize === undefined ? {} : { targetHiddenSize }) };
}

/** llama.cpp's name for the kind of draft head a file is, or undefined for an ordinary model. `draft-dflash` runs the
 *  whole DFlash family (DFlash, DFlash2, DSpark, LiliCorr). */
export function draftHeadType(architecture: string): 'draft-dflash' | 'draft-eagle3' | undefined {
  if (architecture === 'dflash') return 'draft-dflash';
  return architecture === 'eagle3' ? 'draft-eagle3' : undefined;
}

/** How `draft` can speed up `target`: as its draft head, as a smaller model, or not at all. */
export function draftCompatibility(target: DraftIdentity | null, draft: DraftIdentity | null): 'head' | 'model' | null {
  if (!target || !draft || target.vocabulary !== draft.vocabulary || draftHeadType(target.architecture)) return null;
  if (!draftHeadType(draft.architecture)) return 'model';
  return draft.targetHiddenSize === target.targetHiddenSize ? 'head' : null;
}
