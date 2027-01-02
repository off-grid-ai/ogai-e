// The setup steps people copy from the READMEs. scripts/release/try-react-native.mjs builds a real app with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const { dependencies } = JSON.parse(read('package.json'));

test('both READMEs install the engine, at the version this package is made for', () => {
  const engine = `@ogai/llama.rn@${dependencies['@ogai/llama.rn']}`;
  for (const name of ['README.md', '../../README.md']) {
    const lines = read(name).match(/npm install [^`\n]*@ogai\/react-native\b[^`\n]*/g) ?? [];
    assert.ok(lines.length > 0, `${name} has no install line`);
    for (const line of lines) assert.ok(line.split(' ').includes(engine), `${name} should install ${engine}: ${line}`);
  }
});

test('the README adds Whisper at the version this package is made for', () => {
  assert.ok(read('README.md').includes(`whisper.rn@${dependencies['whisper.rn']}\``));
});
