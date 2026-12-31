// The licences of every crate built into speaker-diarize, as one text.
//
//   cargo metadata --format-version 1 --locked --filter-platform <Rust target> | node licences.mjs
import fs from 'node:fs';
import path from 'node:path';

const { packages, resolve } = JSON.parse(fs.readFileSync(0, 'utf8'));
const used = new Set();
const walk = id => {
  if (used.has(id)) return;
  used.add(id);
  // What only builds or tests a crate is not in the program.
  for (const { pkg, dep_kinds } of resolve.nodes.find(node => node.id === id).deps)
    if (dep_kinds.some(({ kind }) => kind === null)) walk(pkg);
};
walk(resolve.root);
used.delete(resolve.root);
const texts = packages
  .filter(({ id }) => used.has(id))
  .map(({ name, version, license, repository, manifest_path }) => {
    const dir = path.dirname(manifest_path);
    const files = fs.readdirSync(dir).filter(file => /^(licen[cs]e|copying|notice|unlicense)/i.test(file));
    const own = files
      .map(file => path.join(dir, file))
      .filter(file => fs.statSync(file).isFile())
      .map(file => fs.readFileSync(file, 'utf8').trim());
    return [`${name} ${version}: ${license ?? 'see below'}, ${repository ?? 'crates.io'}`, ...own].join('\n\n');
  });
process.stdout.write(texts.join(`\n\n${'-'.repeat(80)}\n\n`) + '\n');
