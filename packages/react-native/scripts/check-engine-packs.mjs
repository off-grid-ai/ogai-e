#!/usr/bin/env node
/**
 * Release check for an Android app: the engine updates people can download fit the engine inside this release.
 *
 *   node scripts/check-engine-packs.mjs --react-native 0.83.1
 *
 * Reads the live manifest and its signature, checks them with this package's own verifier and pinned key, and compares
 * every pack with the app's React Native and with the llama.rn this package brings. A phone ignores a pack that does
 * not fit, so a mismatch harms nobody; it means the release would get no engine updates.
 *
 * Needs Node 22.18+ and npm only: a release job can run it from a bare checkout, with nothing installed.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What is wrong with the published packs for this release; empty when they fit. */
export function packProblems(packs, release) {
  const problems = packs.some(pack => pack.abi === 'arm64-v8a') ? [] : ['no arm64-v8a pack is published'];
  for (const pack of packs) {
    const name = `${pack.engineVersion} (${pack.abi})`;
    if (pack.reactNative !== release.reactNative)
      problems.push(`${name} is built for React Native ${pack.reactNative}; this release has ${release.reactNative}`);
    if (pack.bridge !== release.bridge)
      problems.push(`${name} is built for another llama.rn bridge than ${release.engineVersion}`);
    if (pack.llamaBuild < release.llamaBuild)
      problems.push(`${name} carries llama.cpp b${pack.llamaBuild}, older than this release's b${release.llamaBuild}`);
  }
  return problems;
}

// eslint-disable-next-line sonarjs/no-os-command-from-path -- the npm of the machine that releases
const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8' });

async function get(url) {
  const answer = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.text();
}

async function check(reactNative) {
  const { dependencies } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const engineVersion = dependencies['@ogai/llama.rn'];
  const engine = JSON.parse(npm('view', `@ogai/llama.rn@${engineVersion}`, 'offgrid', '--json'));
  const release = {
    engineVersion,
    reactNative,
    bridge: engine.engineBridge,
    llamaBuild: Number(engine.llamaCpp.replace(/^b/, ''))
  };
  // The phone's own verifier, beside the two packages it imports.
  const dir = mkdtempSync(path.join(tmpdir(), 'engine-packs-'));
  try {
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    copyFileSync(path.join(ROOT, 'src/updates/manifest.ts'), path.join(dir, 'manifest.ts'));
    const needs = ['tweetnacl', 'tweetnacl-util'].map(name => `${name}@${dependencies[name]}`);
    npm('install', '--silent', '--no-audit', '--no-fund', '--no-save', '--prefix', dir, ...needs);
    const { ENGINE_PACK_SOURCE, verifyManifest } = await import(pathToFileURL(path.join(dir, 'manifest.ts')).href);
    const { manifestUrl, publicKey } = ENGINE_PACK_SOURCE;
    const [body, signature] = await Promise.all([get(manifestUrl), get(`${manifestUrl}.sig`)]);
    return { release, problems: packProblems(verifyManifest(body, signature, publicKey), release) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// An app runs it through the link in its node_modules, so the script's own path is looked up first.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const reactNative = process.argv[process.argv.indexOf('--react-native') + 1];
    if (!/^\d+\.\d+\.\d+/.test(reactNative ?? '')) throw new Error('say which React Native: --react-native 0.83.1');
    const { release, problems } = await check(reactNative);
    if (problems.length) {
      const list = problems.map(line => `  - ${line}`).join('\n');
      const said = `the published ones do not fit llama.rn ${release.engineVersion}:`;
      throw new Error([said, list, 'Publish the packs for this engine first.'].join('\n'));
    }
    console.log(`Engine packs: the published ones fit llama.rn ${release.engineVersion}.`);
  } catch (error) {
    console.error(`Engine packs: ${error.message}`);
    process.exit(1);
  }
}
