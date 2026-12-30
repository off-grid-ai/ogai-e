// The header of a GGUF model file.

export const SIZES = { block_count: 28, embedding_length: 2048, feed_forward_length: 6144, 'attention.head_count': 16 };

/** A GGUF file's header, as llama.cpp writes one. */
export function gguf(name, sizes = SIZES) {
  const u32 = value => Buffer.from(Uint32Array.of(value).buffer);
  const u64 = value => Buffer.from(BigUint64Array.of(BigInt(value)).buffer);
  const text = value => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  const word = (key, value) => Buffer.concat([text(key), u32(8), text(value)]);
  const number = (key, value) => Buffer.concat([text(key), u32(4), u32(value)]);
  const values = [
    word('general.architecture', 'qwen3'),
    word('general.name', name),
    ...Object.entries(sizes).map(([key, value]) => number(`qwen3.${key}`, value))
  ];
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(values.length), ...values]);
}
