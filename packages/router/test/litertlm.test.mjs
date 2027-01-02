import { test } from 'node:test';
import assert from 'node:assert/strict';
import { litertlmReadsPictures } from '../dist/index.mjs';

/** A .litertlm's first bytes: magic, version, where the header ends, then the names of its parts. */
function litertlm(parts, { end } = {}) {
  const header = Buffer.from(parts.join('\0'), 'latin1');
  const fixed = Buffer.alloc(32);
  fixed.write('LITERTLM', 'latin1');
  fixed.writeUInt32LE(1, 8);
  fixed.writeBigUInt64LE(BigInt(end ?? 32 + header.length), 24);
  return new Uint8Array(Buffer.concat([fixed, header, Buffer.from('weights')]));
}

test('a file with a vision encoder takes pictures', () => {
  assert.equal(
    litertlmReadsPictures(litertlm(['tf_lite_prefill_decode', 'tf_lite_vision_encoder', 'tf_lite_vision_adapter'])),
    true
  );
  assert.equal(litertlmReadsPictures(litertlm(['TF_LITE_PREFILL_DECODE', 'TF_LITE_VISION_ENCODER'])), true);
});

test('a file that names its parts, none for pictures, does not', () => {
  assert.equal(litertlmReadsPictures(litertlm(['tf_lite_prefill_decode', 'tf_lite_embedder'])), false);
});

test('a file that does not say is left open', () => {
  assert.equal(litertlmReadsPictures(litertlm(['SP_Tokenizer'])), undefined);
  assert.equal(litertlmReadsPictures(litertlm(['tf_lite_prefill_decode'], { end: 9_000_000 })), undefined);
  assert.equal(litertlmReadsPictures(new TextEncoder().encode('GGUF tf_lite_vision_encoder')), undefined);
  assert.equal(litertlmReadsPictures(new TextEncoder().encode('LITERTLM')), undefined);
  assert.equal(litertlmReadsPictures(new Uint8Array()), undefined);
});

test('what the weights hold is not read as a part', () => {
  const file = litertlm(['tf_lite_prefill_decode']);
  const more = new Uint8Array([...file, ...new TextEncoder().encode('tf_lite_vision_encoder')]);
  assert.equal(litertlmReadsPictures(more), false);
});
