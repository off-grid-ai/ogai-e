#!/usr/bin/env node
// Build ogai-e as one file with Node.js inside (a Node single executable application), for this machine.
//
//   node scripts/build-binary.mjs            -> bin/ogai-e-<platform>-<arch>[.exe]
//
// The release workflow runs it on a Linux, a macOS and a Windows runner. The Node.js it runs under is the one
// that goes inside, so run it with the Node.js you want to ship (22.15 or newer, for zstd).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'bin');
const work = path.join(out, 'work');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });

// 1. The code in one CommonJS file: the router, tar, packs.json and the version.
const script = path.join(work, 'ogai-e.cjs');
await build({
  entryPoints: [path.join(root, 'src', 'cli.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: script,
  // This file is its own Node.js: on Windows, voices start it again to run eSpeak NG's script (src/voice/espeak.ts).
  banner: {
    js: `if (/espeak-ng\\.cjs$/.test(process.argv[2] ?? '')) {
  process.argv.splice(1, 1);
  return require('node:module').createRequire(process.argv[1])(process.argv[1]);
}`
  },
  // Nothing lies beside the program: src/shipped.ts takes what the package ships from inside it.
  define: { 'import.meta.url': '""' },
  tsconfig: path.join(root, 'tsconfig.json'),
  logLevel: 'warning'
});
// The shebang is for npx; inside the binary it is not needed.
fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace(/^#!.*\n/, ''));

// 2. The blob Node.js runs at start, with the files the code opens (src/shipped.ts).
const shipped = ['voices', 'kev', 'models'].flatMap(folder =>
  fs
    .readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.parentPath.includes('__pycache__'))
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
);
const list = path.join(work, 'shipped.json');
fs.writeFileSync(list, JSON.stringify(shipped));
const assets = { 'shipped.json': list, ...Object.fromEntries(shipped.map(name => [name, path.join(root, name)])) };
const blob = path.join(work, 'sea.blob');
const config = path.join(work, 'sea-config.json');
fs.writeFileSync(
  config,
  JSON.stringify({ main: script, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, assets })
);
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });

// 3. A copy of this Node.js (copyFileSync keeps it executable) with the blob inside.
const win = process.platform === 'win32';
const mac = process.platform === 'darwin';
const target = path.join(out, `ogai-e-${process.platform}-${process.arch}${win ? '.exe' : ''}`);
fs.copyFileSync(process.execPath, target);
if (mac) execFileSync('/usr/bin/codesign', ['--remove-signature', target], { stdio: 'inherit' });
const { inject } = createRequire(import.meta.url)('postject');
await inject(target, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(mac ? { machoSegmentName: 'NODE_SEA' } : {})
});
// macOS runs only signed programs on Apple silicon: an ad-hoc signature is enough for a download from GitHub.
if (mac) execFileSync('/usr/bin/codesign', ['--sign', '-', target], { stdio: 'inherit' });
fs.rmSync(work, { recursive: true, force: true });
console.log(target);
