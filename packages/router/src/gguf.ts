// The one reader of GGUF headers: what a model file says of itself, its chat template, and the tensor types it uses.
// Pure: it takes bytes, or a way to read some, so it runs the same in Node, React Native and an embedded JS engine.
// llmSlotPlan reads its result to size chat slots from real memory.
import type { KvShape } from './gateway-concurrency';

/** How many leading bytes to read: the hyperparameters sit before the tokenizer's arrays, so a few MB is plenty. */
export const GGUF_HEADER_BYTES = 4 * 1024 * 1024;

/** Anything smaller is not a model: a stub, or a download that was cut off. */
export const GGUF_MIN_BYTES = 1024;

const MAGIC = 'GGUF';

/** Whether these first bytes are a GGUF's, for a file whose size is not known. */
export const startsAsGguf = (start: Uint8Array): boolean => new TextDecoder().decode(start.subarray(0, 4)) === MAGIC;

/** Whether a file of this size that starts with these bytes is a GGUF at all. */
export const isGguf = (size: number, start: Uint8Array): boolean => size >= GGUF_MIN_BYTES && startsAsGguf(start);

/** The longest chat a model was trained on, in tokens, from the header in its file. Its key starts with the model's
 *  own architecture. */
export function trainedContext(header: Readonly<Record<string, unknown>> | null | undefined): number | undefined {
  const keys = [String(header?.['general.architecture']), 'llama', 'general'].map(owner => `${owner}.context_length`);
  const named = [...keys, 'context_length'].map(key => header?.[key]).find(Boolean);
  const tokens = Number.parseInt(String(named), 10);
  return tokens > 0 ? tokens : undefined;
}

/** The tensor types our llama.cpp (b13741-ogai1, ggml/include/ggml.h) loads. 4, 5, 31-33 and 36-38 were removed upstream;
 *  142 (NVQ2) exists only in our fork. Add to it when the engine gains a type. */
const KNOWN_TENSOR_TYPES: ReadonlySet<number> = new Set([
  0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 34, 35,
  39, 40, 41, 42, 43, 44, 142, 143
]);

/** The first of a model's tensor types that our engine can't load: the model was made for another one. */
export const unknownTensorType = (types: Iterable<number>): number | undefined =>
  [...types].find(type => !KNOWN_TENSOR_TYPES.has(type));

// GGUF value types (from the spec).
const UINT8 = 0;
const INT8 = 1;
const UINT16 = 2;
const INT16 = 3;
const UINT32 = 4;
const INT32 = 5;
const FLOAT32 = 6;
const BOOL = 7;
const STRING = 8;
const ARRAY = 9;
const UINT64 = 10;
const INT64 = 11;
const FLOAT64 = 12;
const SIZES: Record<number, number> = {
  [UINT8]: 1,
  [INT8]: 1,
  [UINT16]: 2,
  [INT16]: 2,
  [UINT32]: 4,
  [INT32]: 4,
  [FLOAT32]: 4,
  [BOOL]: 1,
  [UINT64]: 8,
  [INT64]: 8,
  [FLOAT64]: 8
};

/** One metadata value: a number, a list of numbers (per-layer counts), text, or nothing kept. */
interface Value {
  num?: number;
  nums?: number[];
  text?: string;
}

/** Where a header is read from. `read` gives exactly the bytes asked for. */
export interface GgufSource {
  size: number;
  read(at: number, length: number): Uint8Array;
}

/** How much is read at once: a tokenizer makes a header several MB, and most of it is skipped. */
const WINDOW = 1 << 20;
/** A longer list is no per-layer one, and is not kept. */
const LONGEST_LIST = 4096;

class Reader {
  private window: DataView = new DataView(new ArrayBuffer(0));
  private start = 0;
  constructor(
    private readonly source: GgufSource,
    public at = 0
  ) {}
  /** Moves past `n` bytes without reading them. */
  skip(n: number): void {
    if (this.at + n > this.source.size) throw new RangeError('gguf: header ends early');
    this.at += n;
  }
  /** Where the next `n` bytes are in the window. */
  private need(n: number): number {
    const from = this.at;
    this.skip(n);
    if (from < this.start || from + n > this.start + this.window.byteLength) {
      const bytes = this.source.read(from, Math.min(Math.max(n, WINDOW), this.source.size - from));
      this.window = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.start = from;
    }
    return from - this.start;
  }
  u32(): number {
    const at = this.need(4);
    return this.window.getUint32(at, true);
  }
  u64(): number {
    const at = this.need(8);
    return Number(this.window.getBigUint64(at, true));
  }
  str(): string {
    const length = this.u64();
    const at = this.need(length);
    return new TextDecoder().decode(new Uint8Array(this.window.buffer, this.window.byteOffset + at, length));
  }
  scalar(type: number): number {
    const at = this.need(SIZES[type] ?? 0);
    switch (type) {
      case UINT8:
        return this.window.getUint8(at);
      case INT8:
        return this.window.getInt8(at);
      case UINT16:
        return this.window.getUint16(at, true);
      case INT16:
        return this.window.getInt16(at, true);
      case UINT32:
        return this.window.getUint32(at, true);
      case INT32:
        return this.window.getInt32(at, true);
      case FLOAT32:
        return this.window.getFloat32(at, true);
      case BOOL:
        return this.window.getUint8(at);
      case UINT64:
        return Number(this.window.getBigUint64(at, true));
      case INT64:
        return Number(this.window.getBigInt64(at, true));
      case FLOAT64:
        return this.window.getFloat64(at, true);
      default:
        throw new Error(`gguf: unknown value type ${type}`);
    }
  }
  /** A value; short lists of numbers are kept (per-layer head counts), other lists are skipped. */
  value(type: number): Value {
    if (type === STRING) return { text: this.str() };
    if (type !== ARRAY) return { num: this.scalar(type) };
    const element = this.u32();
    const length = this.u64();
    if (element in SIZES && length <= LONGEST_LIST) return { nums: Array.from({ length }, () => this.scalar(element)) };
    this.skipItems(element, length);
    return {};
  }
  skipValue(type: number): void {
    if (type === ARRAY) this.skipItems(this.u32(), this.u64());
    else this.skipItems(type, 1);
  }
  private skipItems(type: number, count: number): void {
    const size = SIZES[type] ?? 0;
    if (size) return this.skip(size * count);
    if (type !== STRING && type !== ARRAY) throw new Error(`gguf: unknown value type ${type}`);
    for (let i = 0; i < count; i++) {
      if (type === STRING) this.skip(this.u64());
      else this.skipValue(ARRAY);
    }
  }
}

/** A model's KV shape, plus its repeating layer count (block_count). */
export interface GgufKvShape extends KvShape {
  blocks: number;
  architecture: string;
  /** Set for a mixture-of-experts model: how many experts it has. */
  experts?: number;
}

/**
 * The attention shape that sizes a model's KV cache, from the first bytes of its GGUF file (GGUF_HEADER_BYTES is
 * enough): layers that keep a cache (only the full-attention ones in a hybrid, only the non-sliding layers that own
 * their cache in Gemma), KV heads, and K/V head sizes. Null when the bytes are not a readable GGUF header.
 */
export function ggufKvShape(bytes: Uint8Array): GgufKvShape | null {
  const values = readValues(bytes);
  return values && shapeOf(values);
}

/**
 * What a GGUF file's header says of the model (its architecture, name and sizes), up to its tokenizer. A per-layer list
 * counts as its largest value. Empty when the bytes are not a readable GGUF header.
 */
export const ggufValues = (bytes: Uint8Array): Map<string, string | number> => plain(readValues(bytes) ?? []);

/** A file's whole header. */
export interface GgufHeader {
  /** What it says of the model, as `ggufValues` gives it. Some exports put part of it after the tokenizer. */
  values: Map<string, string | number>;
  /** The model's chat template. */
  template?: string;
  /** Where the list of the tokenizer's tokens is in the file. Models with the same bytes there share a vocabulary. */
  tokens?: { at: number; length: number };
  /** Every tensor's name and type. Left out when the file ends, or stops making sense, before the end of its header. */
  tensors?: { name: string; type: number }[];
}

/** Reads a file's whole header through a small window. What was read before a header breaks off is kept. Null when the
 *  file is not a GGUF. */
export function readGgufHeader(source: GgufSource): GgufHeader | null {
  const values = new Map<string, Value>();
  const header: GgufHeader = { values: new Map() };
  try {
    const open = opened(source);
    if (!open) return null;
    const { r, tensors, count } = open;
    for (let i = 0; i < count; i++) {
      const key = r.str();
      const type = r.u32();
      const at = r.at;
      if (!key.startsWith('tokenizer.')) values.set(key, r.value(type));
      else if (key === 'tokenizer.chat_template' && type === STRING) header.template = r.str();
      else r.skipValue(type);
      if (key === 'tokenizer.ggml.tokens') header.tokens = { at, length: r.at - at };
    }
    header.tensors = Array.from({ length: tensors }, () => tensor(r));
  } catch {
    // It breaks off here.
  }
  header.values = plain(values);
  return header;
}

function tensor(r: Reader): { name: string; type: number } {
  const name = r.str();
  const dimensions = r.u32();
  r.skip(8 * dimensions);
  const type = r.u32();
  r.skip(8); // where its data is
  return { name, type };
}

/** A reader past the fixed part of a header, with how many tensors and values it says follow. Null for another kind of
 *  file, or the first version of this one, which no current model uses. */
function opened(source: GgufSource): { r: Reader; tensors: number; count: number } | null {
  const r = new Reader(source, 4);
  if (source.size < 24 || new TextDecoder().decode(source.read(0, 4)) !== MAGIC || r.u32() < 2) return null;
  return { r, tensors: r.u64(), count: r.u64() };
}

function plain(values: Iterable<[string, Value]>): Map<string, string | number> {
  const known = new Map<string, string | number>();
  for (const [key, { text, num, nums }] of values) {
    const value = text ?? num ?? (nums?.length ? Math.max(...nums) : undefined);
    if (value !== undefined) known.set(key, value);
  }
  return known;
}

/** The values before the tokenizer. Null when the bytes end before it. */
function readValues(bytes: Uint8Array): Map<string, Value> | null {
  try {
    const open = opened({ size: bytes.byteLength, read: (at, length) => bytes.subarray(at, at + length) });
    if (!open) return null;
    const values = new Map<string, Value>();
    for (let i = 0; i < open.count; i++) {
      const key = open.r.str();
      const type = open.r.u32();
      if (key.startsWith('tokenizer.')) break;
      values.set(key, open.r.value(type));
    }
    return values;
  } catch {
    return null;
  }
}

function shapeOf(values: Map<string, Value>): GgufKvShape | null {
  const architecture = values.get('general.architecture')?.text;
  if (!architecture) return null;
  const num = (key: string): number | undefined => {
    const v = values.get(`${architecture}.${key}`);
    return v?.num ?? (v?.nums?.length ? Math.max(...v.nums) : undefined);
  };
  const blocks = num('block_count');
  const heads = num('attention.head_count');
  const kvHeads = num('attention.head_count_kv') ?? heads;
  const embedding = num('embedding_length');
  const keyDim = num('attention.key_length') ?? (embedding && heads ? embedding / heads : undefined);
  const valueDim = num('attention.value_length') ?? keyDim;
  if (!blocks || !kvHeads || !keyDim || !valueDim) return null;
  const experts = num('expert_count');
  return {
    architecture,
    blocks,
    ...(experts ? { experts } : {}),
    kvHeads,
    keyDim,
    valueDim,
    attentionLayers: cachingLayers(values, architecture, blocks)
  };
}

/** Layers that keep a full KV cache: all, every interval-th one in a hybrid, or the non-sliding owners in Gemma. */
function cachingLayers(values: Map<string, Value>, architecture: string, blocks: number): number {
  const pattern = values.get(`${architecture}.attention.sliding_window_pattern`)?.nums;
  if (pattern) {
    const owning = blocks - (values.get(`${architecture}.attention.shared_kv_layers`)?.num ?? 0);
    return pattern.slice(0, owning).filter(sliding => sliding === 0).length || 1;
  }
  // LFM-style hybrids list each layer's KV heads; a layer with 0 keeps no attention cache.
  const perLayer = values.get(`${architecture}.attention.head_count_kv`)?.nums;
  if (perLayer?.length === blocks) return perLayer.filter(heads => heads > 0).length || 1;
  const interval = values.get(`${architecture}.full_attention_interval`)?.num;
  if (interval && interval > 1) return Math.floor(blocks / interval);
  return blocks;
}
