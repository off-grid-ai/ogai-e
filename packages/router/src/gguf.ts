// Reading a GGUF header for what sizes the KV cache. Pure: it takes the file's first bytes, so it runs the same in
// Node, React Native and an embedded JS engine. llmSlotPlan reads its result to size chat slots from real memory.
import type { KvShape } from './gateway-concurrency';

/** How many leading bytes to read: the hyperparameters sit before the tokenizer's arrays, so a few MB is plenty. */
export const GGUF_HEADER_BYTES = 4 * 1024 * 1024;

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

class Reader {
  private readonly view: DataView;
  constructor(
    private readonly bytes: Uint8Array,
    public at = 0
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number): number {
    if (this.at + n > this.bytes.byteLength) throw new RangeError('gguf: header ends early');
    const start = this.at;
    this.at += n;
    return start;
  }
  u32(): number {
    return this.view.getUint32(this.need(4), true);
  }
  u64(): number {
    return Number(this.view.getBigUint64(this.need(8), true));
  }
  str(): string {
    const length = this.u64();
    const start = this.need(length);
    return new TextDecoder().decode(this.bytes.subarray(start, start + length));
  }
  scalar(type: number): number {
    const at = this.need(SIZES[type] ?? 0);
    switch (type) {
      case UINT8:
        return this.view.getUint8(at);
      case INT8:
        return this.view.getInt8(at);
      case UINT16:
        return this.view.getUint16(at, true);
      case INT16:
        return this.view.getInt16(at, true);
      case UINT32:
        return this.view.getUint32(at, true);
      case INT32:
        return this.view.getInt32(at, true);
      case FLOAT32:
        return this.view.getFloat32(at, true);
      case BOOL:
        return this.view.getUint8(at);
      case UINT64:
        return Number(this.view.getBigUint64(at, true));
      case INT64:
        return Number(this.view.getBigInt64(at, true));
      case FLOAT64:
        return this.view.getFloat64(at, true);
      default:
        throw new Error(`gguf: unknown value type ${type}`);
    }
  }
  /** A value; arrays of numbers are kept (per-layer head counts), other arrays are skipped. */
  value(type: number): Value {
    if (type === STRING) return { text: this.str() };
    if (type !== ARRAY) return { num: this.scalar(type) };
    const element = this.u32();
    const length = this.u64();
    if (element === STRING || element === ARRAY) {
      for (let i = 0; i < length; i++) this.value(element);
      return {};
    }
    const nums: number[] = [];
    for (let i = 0; i < length; i++) nums.push(this.scalar(element));
    return { nums };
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
export function ggufValues(bytes: Uint8Array): Map<string, string | number> {
  const known = new Map<string, string | number>();
  for (const [key, { text, num, nums }] of readValues(bytes) ?? []) {
    const value = text ?? num ?? (nums?.length ? Math.max(...nums) : undefined);
    if (value !== undefined) known.set(key, value);
  }
  return known;
}

function readValues(bytes: Uint8Array): Map<string, Value> | null {
  try {
    if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'GGUF') return null;
    const r = new Reader(bytes, 4);
    if (r.u32() < 2) return null;
    r.u64(); // tensor count
    const count = r.u64();
    const values = new Map<string, Value>();
    for (let i = 0; i < count; i++) {
      const key = r.str();
      const type = r.u32();
      if (key.startsWith('tokenizer.')) break;
      values.set(key, r.value(type));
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
