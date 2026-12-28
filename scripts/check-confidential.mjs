#!/usr/bin/env node
// Fails when a tracked file holds a term that must never be public: results we got under NDA or before a chip
// maker cleared them, unreleased part numbers, and licence terms we may not quote. The patterns are narrow on
// purpose ("MediaTek" or "Snapdragon" alone are public words); widen them here, in one place.
// Usage: node scripts/check-confidential.mjs            scan every tracked file
//        node scripts/check-confidential.mjs <files...> scan only these (pre-commit, PR diffs)
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const RULES = [
  { name: 'Snapdragon X Elite / X Plus results', re: /\bX[\s-]?(Elite|Plus)\b|\bX1[EP][\s-]?\d{2}/i },
  {
    name: 'Snapdragon on Windows results',
    re: /\bsnapdragon\s+x\b|\bwindows\s+on\s+(arm|snapdragon)\b|\bcopilot\+\s*pc\b/i
  },
  { name: 'Unreleased Qualcomm part SM8975', re: /\bSM[\s-]?8975\b/i },
  {
    name: 'MediaTek licence terms',
    re: /mediatek[^\n]{0,60}\b(licen[cs]e|licensing|nda|agreement)\b|\b(licen[cs]e|nda|agreement)\b[^\n]{0,60}mediatek/i
  }
];

// Files that must name a rule to enforce it.
const SELF = new Set(['scripts/check-confidential.mjs', 'scripts/confidential-allow.tsv']);
const MAX_BYTES = 5 * 1024 * 1024;
// Reviewed lines that match a pattern but hold no result (a plan, a public spec). One per line: <path><TAB><exact
// line>. Editing an allowed line drops it off this list, so every change to it is reviewed again.
const ALLOW = new Set(
  (() => {
    try {
      return readFileSync(new URL('./confidential-allow.tsv', import.meta.url), 'utf8').split('\n');
    } catch {
      return [];
    }
  })().filter(l => l && !l.startsWith('#'))
);

const args = process.argv.slice(2);
const files = args.length
  ? args
  : execFileSync('/usr/bin/git', ['ls-files', '-z'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: '/usr/bin:/bin' }
    })
      .split('\0')
      .filter(Boolean);

let hits = 0;
for (const file of files) {
  if (SELF.has(file)) continue;
  let text;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    const buf = readFileSync(file);
    if (buf.includes(0)) continue; // binary
    text = buf.toString('utf8');
  } catch {
    continue; // deleted in this diff, or a submodule gitlink
  }
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (ALLOW.has(`${file}\t${line}`)) return;
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        hits++;
        console.error(`${file}:${i + 1}: ${rule.name}`);
      }
    }
  });
}
if (hits) {
  console.error(`\n${hits} confidential term(s) found. Remove them; this repo is public and its history is forever.`);
  process.exit(1);
}
console.log(`confidential-terms: ${files.length} files clean`);
