import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as router from '../dist/index.mjs';
import { ggufKvShape, ggufValues, isGguf, readGgufHeader, unknownTensorType } from '../dist/index.mjs';
import { gguf, tokens } from './gguf-bytes.mjs';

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

/** Reads a whole header, noting how much was asked for. */
function read(bytes) {
  const asked = [];
  const source = {
    size: bytes.length,
    read(at, length) {
      assert.ok(at + length <= bytes.length, 'it asks for what is there');
      asked.push(length);
      return bytes.subarray(at, at + length);
    }
  };
  return { header: readGgufHeader(source), asked };
}

test('reads a whole header through a small window: values on both sides of the tokenizer, template and tensors', () => {
  const entries = [
    ['general.architecture', 'qwen35'],
    ['qwen35.context_length', 32768],
    tokens(120_000),
    ['tokenizer.chat_template', '{{ messages }}'],
    ['qwen35.nextn_predict_layers', 1]
  ];
  const bytes = gguf(entries, [12, 14, 0]);
  assert.ok(bytes.length > 2 ** 21);
  const { header, asked } = read(bytes);
  assert.deepEqual([...header.values], [entries[0], entries[1], entries[4]]);
  assert.equal(header.template, '{{ messages }}');
  assert.deepEqual(
    header.tensors.map(({ type }) => type),
    [12, 14, 0]
  );
  assert.equal(header.tensors[1].name, 'blk.1.weight');
  assert.ok(Math.max(...asked) <= 2 ** 20);
  // The tokens are found, not kept: a second file with the same list has the same bytes there.
  const { at, length } = header.tokens;
  const other = gguf([['general.architecture', 'dflash'], tokens(120_000)]);
  const same = read(other).header.tokens;
  assert.ok(bytes.subarray(at, at + length).equals(other.subarray(same.at, same.at + same.length)));
});

test('a header that breaks off keeps what came before, and says nothing of its tensors', () => {
  const whole = gguf([['general.architecture', 'llama'], ['llama.context_length', 4096], tokens(1000)], [142]);
  const { header } = read(whole.subarray(0, whole.length - 100));
  assert.equal(header.values.get('llama.context_length'), 4096);
  assert.equal(header.tensors, undefined);
  assert.equal(read(whole.subarray(0, 200)).header.tokens, undefined);
  assert.equal(read(Buffer.from('this is not a model, whatever its name says')).header, null);
  assert.equal(ggufValues(Buffer.from('GGUF')).size, 0);
});

test('the first version of the format is not read', () => {
  const bytes = gguf([['general.architecture', 'llama']]);
  bytes.writeUInt32LE(1, 4);
  assert.equal(read(bytes).header, null);
});

test('names the tensor type another engine made, and none that ours loads', () => {
  assert.equal(unknownTensorType([12, 144]), 144);
  // Our fork's NVQ2 and ternary types, and llama.cpp's F8_E5M2.
  assert.equal(unknownTensorType([0, 44, 142, 143]), undefined);
});

test('a model file starts with the right bytes and is more than a stub', () => {
  assert.equal(isGguf(5000, Buffer.from('GGUF')), true);
  assert.equal(isGguf(5000, Buffer.from('<htm')), false);
  assert.equal(isGguf(100, Buffer.from('GGUF')), false);
});

test('the longest chat a model was trained on is under its own architecture, or one of the older names', () => {
  const trained = header => router.trainedContext(header);
  assert.equal(trained({ 'general.architecture': 'gemma4', 'gemma4.context_length': '131072' }), 131072);
  assert.equal(trained({ 'general.context_length': '8192' }), 8192);
  assert.equal(trained({ context_length: '4096' }), 4096);
  for (const none of [undefined, null, {}, { 'llama.context_length': '0' }, { 'llama.context_length': 'x' }])
    assert.equal(trained(none), undefined);
});

test('a file is a GGUF by its first bytes alone when nobody knows its size', () => {
  assert.equal(router.startsAsGguf(new TextEncoder().encode('GGUF\u0003')), true);
  assert.equal(router.startsAsGguf(new TextEncoder().encode('LITERTLM')), false);
});
