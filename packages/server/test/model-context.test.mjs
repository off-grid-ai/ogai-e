import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelContext } from '../dist/index.js';

test('a LiteRT file is as long as its name says, or as the engine makes it', () => {
  assert.equal(modelContext('/m/Gemma3-1B-IT_w4a16_int8kv_aot_ekv1280_G5.litertlm'), 1280);
  assert.equal(modelContext('/m/gemma-4-E2B-it.litertlm'), 4096);
});

test('an MLX folder says it in its settings, in the text part when it has one', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-context-'));
  const says = config => {
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config));
    return modelContext(folder);
  };
  try {
    assert.equal(modelContext(folder), undefined);
    assert.equal(says({ max_position_embeddings: 32768 }), 32768);
    assert.equal(says({ max_position_embeddings: 512, text_config: { max_position_embeddings: 131072 } }), 131072);
    assert.equal(says({}), undefined);
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
});
