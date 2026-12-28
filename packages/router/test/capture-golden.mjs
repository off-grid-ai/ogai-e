import { writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import process from 'node:process';
import { backendLadder } from '../dist/index.mjs';
import { cases } from './ladder-matrix.mjs';
const rows = [...cases()].map(({ name, facts, modality, preference }) => ({
  name,
  modality,
  preference,
  ladder: backendLadder(modality, preference, facts)
}));
writeFileSync(new URL('./fixtures/backend-ladder-golden.json', import.meta.url), JSON.stringify(rows, null, 1) + '\n');
process.stdout.write(`${rows.length} cases\n`);
