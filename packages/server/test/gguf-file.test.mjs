import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  draftCompatibility,
  draftHeadType,
  ggufArchitecture,
  ggufChatTemplate,
  ggufContextLength,
  ggufDraftIdentity,
  ggufHasMtpHead,
  ggufUnknownType,
  isGgufFile
} from '../dist/index.js';
import { gguf, tokens } from '../../router/test/gguf-bytes.mjs';

/** Writes a model file in a folder of the test's own. */
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-gguf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (name, bytes) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  };
}

test('says what a model file is, and reads a new version of it again', t => {
  const write = folder(t);
  const entries = [
    ['general.architecture', 'qwen35'],
    ['qwen35.context_length', 32768],
    tokens(1000),
    ['tokenizer.chat_template', '{{ tools }}'],
    ['qwen35.nextn_predict_layers', 1]
  ];
  const bytes = gguf(entries, [12, 144]);
  const file = write('model.gguf', bytes);
  assert.equal(isGgufFile(file), true);
  assert.equal(ggufArchitecture(file), 'qwen35');
  assert.equal(ggufContextLength(file), 32768);
  assert.equal(ggufChatTemplate(file), '{{ tools }}');
  assert.equal(ggufUnknownType(file), 144);
  assert.equal(ggufHasMtpHead(file), true);
  assert.equal(ggufHasMtpHead(file, bytes.length), true);
  assert.equal(ggufHasMtpHead(file, bytes.length + 1), false, 'a half-downloaded file does not count');

  write('model.gguf', gguf(entries.slice(0, 2), [12]));
  assert.equal(ggufHasMtpHead(file), false);
  assert.equal(ggufUnknownType(file), null);
  assert.equal(ggufChatTemplate(file), null);
});

test('a file that is missing, is not a model or is cut short has nothing to say', t => {
  const write = folder(t);
  const cut = gguf([['general.architecture', 'llama'], tokens(1000)], [144]).subarray(0, 12_000);
  for (const file of ['/no/such/model.gguf', write('page.gguf', 'x'.repeat(5000)), write('cut.gguf', cut)]) {
    assert.equal(ggufContextLength(file), null);
    assert.equal(ggufChatTemplate(file), null);
    assert.equal(ggufHasMtpHead(file), false);
    assert.equal(ggufHasMtpHead(file, 5000), false);
    assert.equal(ggufUnknownType(file), null);
    assert.equal(ggufDraftIdentity(file), null);
    assert.equal(isGgufFile(file), file.endsWith('cut.gguf'));
  }
});

test('a model drafts for another only with the same vocabulary, and a head only for the size it was made for', t => {
  const write = folder(t);
  const model = (architecture, values, words = tokens(50)) =>
    ggufDraftIdentity(
      write(
        `${Math.random()}.gguf`,
        gguf([
          ['general.architecture', architecture],
          ...Object.entries(values).map(([key, value]) => [`${architecture}.${key}`, value]),
          words
        ])
      )
    );
  const target = model('qwen35', { embedding_length: 4096 });
  for (const [draft, fit] of [
    [model('qwen35', { embedding_length: 1024 }), 'model'],
    [model('qwen35', { embedding_length: 1024 }, tokens(50, 'word')), null],
    [model('dflash', { embedding_length: 4096 }), 'head'],
    [model('dflash', { embedding_length: 2560 }), null],
    [model('eagle3', { embedding_length: 2048, target_hidden_size: 4096 }), 'head'],
    [null, null]
  ])
    assert.equal(draftCompatibility(target, draft), fit, JSON.stringify(draft));
  assert.equal(draftCompatibility(model('dflash', { embedding_length: 4096 }), target), null);
  assert.deepEqual(['dflash', 'eagle3', 'qwen35'].map(draftHeadType), ['draft-dflash', 'draft-eagle3', undefined]);
});
