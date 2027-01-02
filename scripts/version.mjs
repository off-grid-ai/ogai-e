#!/usr/bin/env node
// Every OGAI-E package has one version. This writes it everywhere it is written down.
//
//   node scripts/version.mjs                  prints the version
//   node scripts/version.mjs set 0.6.0        writes it in every package, guide and lockfile
//   node scripts/version.mjs next             prints the next patch version
//   node scripts/version.mjs check            fails when a place has another version
//   node scripts/version.mjs notes 0.6.0      prints that version's part of CHANGELOG.md
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const write = (file, text) => writeFileSync(path.join(root, file), text);

const PACKAGES = ['router', 'sdk-js', 'server', 'react-native'];
const ROUTER = '@ogai/router';
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const V = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+|\.dev\d+)?`;

// PyPI writes a preview as 0.6.1.dev42, npm as 0.6.1-next.42.
const forPython = version => version.replace(/-next\.(\d+)$/, '.dev$1');
const same = version => version;

// [file, what stands before the version, what stands after it, how that place writes it]
const PLACES = [
  ['python/pyproject.toml', String.raw`\nversion = "`, '"', forPython],
  ['python/src/ogai/__init__.py', '__version__ = "', '"', forPython],
  ['python/uv.lock', String.raw`\nname = "ogai"\nversion = "`, '"', forPython],
  ['native/router/entry.ts', "export const version = '", "'", same],
  ['swift/Sources/OGAIERouter/Resources/ogai-router.js', 'var version = "', '"', same],
  ['kotlin/ogaie/src/main/assets/ogai-router.js', 'var version = "', '"', same],
  ['kotlin/ogaie/src/main/kotlin/co/getoffgridai/ogaie/Router.kt', 'val version: String = "', '"', same],
  ['kotlin/gradle.properties', 'OGAIE_VERSION=', String.raw`\n`, same]
];
// What a reader copies. A preview leaves these alone, so they always name a version everyone can install.
const GUIDES = [
  ['README.md', 'ogai-e:kotlin-', '"', same],
  ['README.md', String.raw`ogai-e", from: "`, '"', same],
  ['kotlin/README.md', 'ogai-e:kotlin-', '"', same],
  ['swift/README.md', String.raw`ogai-e", from: "`, '"', same]
];

const pattern = (before, after) => new RegExp(`(${before})(${V})(?=${after})`);
const json = file => JSON.parse(read(file));
const current = () => json('packages/router/package.json').version;
const isPreview = version => version.includes('-');

/** The router's range in a package that uses it, in whichever group it is. */
function pointAtRouter(manifest, version) {
  for (const group of ['dependencies', 'devDependencies']) {
    if (manifest[group]?.[ROUTER]) manifest[group][ROUTER] = `^${version}`;
  }
}

function set(version) {
  if (!SEMVER.test(version ?? '')) throw new Error(`not a version: ${version}`);
  const lock = json('package-lock.json');
  for (const name of PACKAGES) {
    const file = `packages/${name}/package.json`;
    const manifest = json(file);
    for (const one of [manifest, lock.packages[`packages/${name}`]]) {
      one.version = version;
      pointAtRouter(one, version);
    }
    write(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  write('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
  for (const [file, before, after, spell] of isPreview(version) ? PLACES : [...PLACES, ...GUIDES]) {
    const text = read(file);
    if (!pattern(before, after).test(text)) throw new Error(`${file} has no version after ${before}`);
    write(
      file,
      text.replace(pattern(before, after), (_, start) => start + spell(version))
    );
  }
}

function check() {
  const version = current();
  const wrong = [];
  for (const name of PACKAGES) {
    const manifest = json(`packages/${name}/package.json`);
    const range = manifest.dependencies?.[ROUTER] ?? manifest.devDependencies?.[ROUTER] ?? `^${version}`;
    if (manifest.version !== version) wrong.push(`packages/${name}/package.json is ${manifest.version}`);
    if (range !== `^${version}`) wrong.push(`packages/${name}/package.json asks for ${ROUTER} ${range}`);
  }
  for (const [file, before, after, spell] of [...PLACES, ...GUIDES]) {
    const found = pattern(before, after).exec(read(file))?.[2];
    if (found !== spell(version)) wrong.push(`${file} says ${found ?? 'nothing'}`);
  }
  if (!notes(version)) wrong.push(`CHANGELOG.md has no "## ${version}"`);
  if (wrong.length) {
    console.error(
      `The packages are ${version}, but:\n  ${wrong.join('\n  ')}\nRun: node scripts/version.mjs set ${version}`
    );
    process.exit(1);
  }
  console.log(`every package, guide and lockfile is ${version}`);
}

function next() {
  const [major, minor, patch] = current().split('-')[0].split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function notes(version) {
  const parts = read('CHANGELOG.md').split(/^## /m);
  const part = parts.find(text => text.split('\n', 1)[0].split(' ')[0] === version);
  return part?.slice(part.indexOf('\n')).trim() ?? '';
}

const [command, value] = process.argv.slice(2);
if (command === 'set') {
  set(value);
  // The phones carry the router as one built file, which has the version in it.
  if (!isPreview(value)) execFileSync(process.execPath, ['native/router/build.mjs'], { cwd: root, stdio: 'inherit' });
} else if (command === 'check') check();
else if (command === 'next') console.log(next());
else if (command === 'notes') console.log(notes(value));
else console.log(current());
