/** A GGUF v3 header written the way llama.cpp writes one: magic, version, counts, key/value pairs, then the tensors.
 *  A number is a uint32, a list one of uint32s or strings. */
export function gguf(entries, types = []) {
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
  const write = value => (typeof value === 'string' ? str(value) : u32(value));
  const kind = value => (typeof value === 'string' ? 8 : 4);
  parts.push(Buffer.from('GGUF'));
  u32(3);
  u64(types.length);
  u64(entries.length);
  for (const [key, value] of entries) {
    str(key);
    if (Array.isArray(value)) {
      u32(9);
      u32(kind(value[0]));
      u64(value.length);
      value.forEach(write);
    } else {
      u32(kind(value));
      write(value);
    }
  }
  types.forEach((type, i) => {
    str(`blk.${i}.weight`);
    u32(2);
    u64(4096);
    u64(4096);
    u32(type);
    u64(i * 64);
  });
  return Buffer.concat([...parts, Buffer.alloc(64)]);
}

/** A tokenizer's list of this many tokens, over a MB for more than 50 thousand. */
export const tokens = (count, word = 'token') => [
  'tokenizer.ggml.tokens',
  Array.from({ length: count }, (_, i) => `${word}-${i}`)
];
