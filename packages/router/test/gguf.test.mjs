import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ggufKvShape } from '../dist/index.mjs';

/** A GGUF v3 header written the way llama.cpp writes one: magic, version, counts, then key/value pairs. */
function gguf(entries) {
  const parts = [];
  const u32 = n => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    parts.push(b);
  };
  const u64 = n => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    parts.push(b);
  };
  const str = s => {
    u64(Buffer.byteLength(s));
    parts.push(Buffer.from(s));
  };
  parts.push(Buffer.from('GGUF'));
  u32(3);
  u64(0);
  u64(entries.length);
  for (const [key, value] of entries) {
    str(key);
    if (typeof value === 'string') {
      u32(8);
      str(value);
    } else if (Array.isArray(value)) {
      u32(9);
      u32(4);
      u64(value.length);
      value.forEach(u32);
    } else {
      u32(4);
      u32(value);
    }
  }
  str('tokenizer.ggml.model');
  return Buffer.concat(parts);
}

test('reads a dense model: every layer keeps a cache, head size from the embedding', () => {
  const shape = ggufKvShape(
    gguf([
      ['general.architecture', 'qwen3'],
      ['qwen3.block_count', 28],
      ['qwen3.attention.head_count', 16],
      ['qwen3.attention.head_count_kv', 8],
      ['qwen3.embedding_length', 2048]
    ])
  );
  assert.deepEqual(shape, {
    architecture: 'qwen3',
    blocks: 28,
    kvHeads: 8,
    keyDim: 128,
    valueDim: 128,
    attentionLayers: 28
  });
});

test('counts only attention layers in a hybrid that lists KV heads per layer', () => {
  const perLayer = [0, 0, 4, 0, 4, 4];
  const shape = ggufKvShape(
    gguf([
      ['general.architecture', 'lfm3'],
      ['lfm3.block_count', 6],
      ['lfm3.attention.head_count', 16],
      ['lfm3.attention.head_count_kv', perLayer],
      ['lfm3.attention.key_length', 128]
    ])
  );
  assert.equal(shape.attentionLayers, 3);
  assert.equal(shape.kvHeads, 4);
});

test('says null for bytes that are not a GGUF header, or one cut short', () => {
  assert.equal(ggufKvShape(Buffer.from('not a model')), null);
  assert.equal(
    ggufKvShape(
      gguf([
        ['general.architecture', 'qwen3'],
        ['qwen3.block_count', 28]
      ]).subarray(0, 40)
    ),
    null
  );
});
