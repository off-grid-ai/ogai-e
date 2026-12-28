// Builds ogai-router.js, the one router bundle the Swift and Kotlin SDKs embed. Run: node native/router/build.mjs
// With --check it fails when a checked-in copy differs from a fresh build (the TS source moved on).
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const copies = [
  join(root, 'swift/Sources/OGAIERouter/Resources/ogai-router.js'),
  join(root, 'kotlin/ogaie/src/main/assets/ogai-router.js'),
];
const out = await build({
  entryPoints: [join(here, 'entry.ts')],
  bundle: true,
  absWorkingDir: root,
  format: 'iife',
  globalName: 'OGAIRouter',
  target: 'es2020',
  platform: 'neutral',
  minify: false,
  legalComments: 'none',
  write: false,
  banner: { js: '// Generated from packages/router by native/router/build.mjs. Do not edit: change the TypeScript.' },
});
const code = out.outputFiles[0].text;
const check = process.argv.includes('--check');
let stale = 0;
for (const file of copies) {
  let current = '';
  try { current = readFileSync(file, 'utf8'); } catch {}
  if (current === code) continue;
  if (check) { console.error(`stale: ${file}`); stale++; continue; }
  writeFileSync(file, code);
  console.log(`wrote ${file} (${code.length} bytes)`);
}
process.exit(stale ? 1 : 0);
