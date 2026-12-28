#!/usr/bin/env node
// Every engine under engines/ is a submodule on an off-grid-ai fork, pinned to a commit that exists on that fork.
// Fails on: a URL outside github.com/off-grid-ai, a submodule with no pinned commit, or a pin the fork does not
// have (a local commit that was never pushed). Needs network for the last check; uses only git.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// git from the system's own directories only, never one a writable PATH entry puts first.
const env = { ...process.env, PATH: '/usr/bin:/bin' };

const git = (...a) =>
  execFileSync('git', a, { encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } }).trim();
const ORG = /^https:\/\/github\.com\/off-grid-ai\/[A-Za-z0-9._-]+?(\.git)?$/;

let cfg = '';
try {
  cfg = git('config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url)$');
} catch {
  console.log('submodules: none');
  process.exit(0);
}
const mods = {};
for (const line of cfg.split('\n')) {
  const [key, value] = line.split(/\s+/, 2);
  const [, name, field] = key.match(/^submodule\.(.+)\.(path|url)$/);
  mods[name] ??= {};
  mods[name][field] = value;
}

const pins = {};
for (const line of git('ls-tree', '-r', 'HEAD').split('\n')) {
  const m = line.match(/^160000 commit ([0-9a-f]{40})\t(.+)$/);
  if (m) pins[m[2]] = m[1];
}

const scratch = mkdtempSync(join(tmpdir(), 'ogai-sub-'));
let bad = 0;
try {
  for (const [name, { path, url }] of Object.entries(mods)) {
    const sha = pins[path];
    if (!ORG.test(url)) {
      console.error(`${name}: ${url} is not an off-grid-ai fork`);
      bad++;
      continue;
    }
    if (!sha) {
      console.error(`${name}: ${path} has no pinned commit in HEAD`);
      bad++;
      continue;
    }
    // A bare, blobless fetch of just the pinned commit: proves the fork has it without cloning the engine.
    const repo = join(scratch, name.replace(/[^A-Za-z0-9._-]/g, '_'));
    execFileSync('git', ['init', '-q', '--bare', repo], { env });
    try {
      execFileSync('git', ['-C', repo, 'fetch', '-q', '--depth=1', '--filter=blob:none', url, sha], {
        stdio: ['ignore', 'ignore', 'pipe'],
        env
      });
      console.log(`${name}: ${sha.slice(0, 12)} on ${url}`);
    } catch {
      console.error(`${name}: ${sha} is not on ${url} (push it to the fork first)`);
      bad++;
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
