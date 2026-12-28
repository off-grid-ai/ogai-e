import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { backendLadder } from '../dist/index.mjs';
import { cases } from './ladder-matrix.mjs';

// One router: the ladder planned by planRoute gives what the hand-written ladder gave, case for case
// (fixtures/backend-ladder-golden.json, captured from the hand-written ladder before the switch).
const golden = JSON.parse(readFileSync(new URL('./fixtures/backend-ladder-golden.json', import.meta.url), 'utf8'));

test('the router-planned ladder matches the hand-written ladder on every case', () => {
  const all = [...cases()];
  assert.equal(all.length, golden.length);
  const diffs = all.flatMap(({ name, facts, modality, preference }, i) => {
    const got = backendLadder(modality, preference, facts);
    return JSON.stringify(got) === JSON.stringify(golden[i].ladder)
      ? []
      : [{ name, modality, preference, want: golden[i].ladder.map(s => s.engine), got: got.map(s => s.engine) }];
  });
  assert.deepEqual(diffs, []);
});
