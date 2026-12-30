import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { extract, type ReadEntry } from 'tar';
import type { PackChip } from './machine.js';

/**
 * An engine pack: lemond (the Lemonade host) with our llama.cpp, stable-diffusion.cpp and whisper.cpp builds on
 * one shared ggml core, for one graphics library, plus processor-only builds of the same engines. The same pack
 * the Off Grid AI desktop app installs. One .tar.zst, pinned by its SHA-256 in packs.json.
 */
export interface PackAsset {
  /** e.g. ogai-cuda */
  id: string;
  /** e.g. b13705-ogai10 */
  version: string;
  url: string;
  sha256: string;
  bytes: number;
  /** A Windows pack that was checked to have chat for the Intel NPU: the program, and an engine service that knows it. */
  intelNpu?: true;
  /** Parts kept apart: too big for every install and fetched when first needed (the voice on CUDA, say), or too big
   *  for one file and installed `withPack`. */
  addons?: Record<string, PackAddon>;
}

/**
 * A part of a pack fetched on first use: a .tar.zst of whole folders under engine/ (each named in `folders`), laid
 * into the installed pack's engine/ only once all of it is unpacked.
 */
export interface PackAddon {
  url: string;
  sha256: string;
  bytes: number;
  /** The folders it adds, relative to engine/, e.g. bin/koko and models/kokoro-onnx. */
  folders: string[];
  /** Installed together with the pack, as one download. */
  withPack?: true;
}

export interface PackManifest {
  schemaVersion: 1;
  /** Keyed `${platform}-${arch}-${chip}`, e.g. linux-x64-cuda. */
  packs: Record<string, PackAsset>;
}

export const packKey = (platform: string, arch: string, chip: PackChip): string => `${platform}-${arch}-${chip}`;

/** The installed pack: `dir` holds engine.json and engine/. */
export interface InstalledPack {
  asset: PackAsset;
  dir: string;
  /** The folder lemond runs from (engine/). */
  engineDir: string;
}

export type Progress = (done: number, total: number) => void;

/** A pack manifest read from a file (--manifest), checked. */
export function readManifest(file: string): PackManifest {
  return checkManifest(JSON.parse(fs.readFileSync(file, 'utf8')) as PackManifest, file);
}

/** Every pack has an id, a version and a SHA-256 before anything is downloaded. */
export function checkManifest(manifest: PackManifest, source: string): PackManifest {
  if (manifest?.schemaVersion !== 1 || typeof manifest.packs !== 'object') {
    throw new Error(`${source} is not an OGAI-E pack manifest.`);
  }
  for (const [key, pack] of Object.entries(manifest.packs)) {
    if (!/^[a-f0-9]{64}$/.test(pack.sha256) || !/^[A-Za-z0-9._-]+$/.test(`${pack.id}${pack.version}`)) {
      throw new Error(`${source}: pack ${key} has no valid id, version or SHA-256.`);
    }
    for (const [name, addon] of Object.entries(pack.addons ?? {})) {
      const safe = (folder: string) =>
        /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(folder) && !folder.split('/').includes('..');
      if (!/^[a-f0-9]{64}$/.test(addon.sha256) || !addon.folders?.length || !addon.folders.every(safe)) {
        throw new Error(`${source}: add-on ${name} of pack ${key} has no valid SHA-256 or folders.`);
      }
    }
  }
  return manifest;
}

async function sha256Of(file: string): Promise<{ hash: ReturnType<typeof createHash>; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  if (fs.existsSync(file)) {
    for await (const chunk of fs.createReadStream(file)) {
      hash.update(chunk as Buffer);
      size += (chunk as Buffer).length;
    }
  }
  return { hash, size };
}

/**
 * Download a file and check its SHA-256 as it arrives. A partial download from an earlier run is kept and
 * continued; a file that does not match its hash is deleted and never used.
 */
export async function downloadVerified(
  url: string,
  sha256: string,
  bytes: number,
  file: string,
  progress?: Progress,
  signal?: AbortSignal
): Promise<void> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  // What is already here counts towards the hash, so a resumed download is checked end to end.
  let { hash, size } = await sha256Of(part);
  if (size > bytes) {
    fs.rmSync(part, { force: true });
    ({ hash, size } = await sha256Of(part));
  }
  if (size < bytes) {
    const res = await fetch(url, { headers: size ? { range: `bytes=${size}-` } : {}, redirect: 'follow', signal });
    if (!res.ok || !res.body) throw new Error(`Download failed: ${url} answered ${res.status}.`);
    const resumed = res.status === 206;
    if (!resumed && size) {
      // The server sent the whole file again: start over.
      fs.rmSync(part, { force: true });
      ({ hash, size } = await sha256Of(part));
    }
    let done = size;
    const count = new Transform({
      transform(chunk: Buffer, _enc, next) {
        hash.update(chunk);
        done += chunk.length;
        progress?.(done, bytes);
        next(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(res.body), count, fs.createWriteStream(part, { flags: 'a' }), { signal });
    size = done;
  }
  const got = hash.digest('hex');
  if (size !== bytes || got !== sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`Checksum mismatch for ${url}: expected ${sha256} (${bytes} bytes), got ${got} (${size} bytes).`);
  }
  fs.renameSync(part, file);
}

/** Unpack a .tar.zst into `dir`. Links in the archive stay links; nothing may land outside `dir`. */
export async function unpackZst(archive: string, dir: string): Promise<void> {
  if (typeof zlib.createZstdDecompress !== 'function') {
    throw new Error(`Unpacking engine packs needs Node.js 22.15 or newer; this is ${process.version}.`);
  }
  fs.mkdirSync(dir, { recursive: true });
  let refused: string | undefined;
  // node-tar's own link guard refuses plain sibling library links (libggml.1.dylib -> libggml.1.3.0.dylib), so
  // it is off and this rule stands in: relative paths with no "..", and links only to a file in the same folder.
  const filter = (entry: string, { type, linkpath }: ReadEntry): boolean => {
    const unsafe =
      path.isAbsolute(entry) ||
      /^[A-Za-z]:/.test(entry) ||
      entry.split(/[\\/]/).includes('..') ||
      ((type === 'SymbolicLink' || type === 'Link') && (!linkpath || /[\\/]/.test(linkpath) || linkpath === '..'));
    if (unsafe) refused ??= entry;
    return !unsafe;
  };
  // tar reads zstd itself (through node:zlib). An engine pack is far bigger unpacked than packed, and its bytes
  // were already checked against the manifest's SHA-256, so the zip-bomb ratio limit is lifted.
  await extract({
    file: archive,
    cwd: dir,
    strict: true,
    preservePaths: true,
    maxDecompressionRatio: Infinity,
    filter
  });
  if (refused) throw new Error(`${archive} holds a path outside its folder (${refused}); nothing from it is used.`);
}

/** The parts of a pack that install together with it. */
const partsOf = (asset: PackAsset): [string, PackAddon][] =>
  Object.entries(asset.addons ?? {}).filter(([, addon]) => addon.withPack);

/** What a pack downloads to install: itself and the parts that come with it. */
export const packBytes = (asset: PackAsset): number =>
  partsOf(asset).reduce((sum, [, { bytes }]) => sum + bytes, asset.bytes);

/**
 * The pack for this machine, installed under `home`/engines: downloaded and checked on first run, reused after. Its
 * `withPack` parts follow, and a part that was cut short is finished the next time.
 */
export async function ensurePack(asset: PackAsset, home: string, progress?: Progress): Promise<InstalledPack> {
  const total = packBytes(asset);
  let before = 0;
  const together: Progress = done => progress?.(before + done, total);
  const installed = await installPack(asset, home, together);
  before = asset.bytes;
  for (const [name, { bytes }] of partsOf(asset)) {
    await ensureAddon(installed, name, home, together);
    before += bytes;
  }
  return installed;
}

/** A pack counts as installed only once it was unpacked whole (its `.sha256` mark is written last). */
async function installPack(asset: PackAsset, home: string, progress: Progress): Promise<InstalledPack> {
  const dir = path.join(home, 'engines', `${asset.id}-${asset.version}`);
  const mark = path.join(dir, '.sha256');
  const installed = { asset, dir, engineDir: path.join(dir, 'engine') };
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === asset.sha256) return installed;
  const archive = path.join(home, 'downloads', `${asset.sha256}.tar.zst`);
  if (!fs.existsSync(archive)) await downloadVerified(asset.url, asset.sha256, asset.bytes, archive, progress);
  const staging = `${dir}.unpacking`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    await unpackZst(archive, staging);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  if (!fs.existsSync(path.join(staging, 'engine', 'engine.json'))) {
    throw new Error(`${asset.url} holds no engine/engine.json: not an OGAI-E engine pack.`);
  }
  fs.writeFileSync(path.join(staging, '.sha256'), asset.sha256);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(staging, dir);
  // The archive is only needed again if the pack is removed; keep the disk free.
  fs.rmSync(archive, { force: true });
  return installed;
}

/** Whether a pack's add-on is in place (its mark is written only after every folder of it moved in). */
export function addonInstalled(pack: InstalledPack, name: string): boolean {
  const addon = pack.asset.addons?.[name];
  const mark = path.join(pack.dir, `.addon-${name}`);
  return Boolean(addon && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === addon.sha256);
}

/**
 * Fetch a pack's add-on into its engine/: downloaded and checked against its SHA-256, unpacked aside, then each of
 * its folders moved in whole, so an engine never sees half of it. Safe to call again; a finished add-on is kept.
 */
export async function ensureAddon(pack: InstalledPack, name: string, home: string, progress?: Progress): Promise<void> {
  const addon = pack.asset.addons?.[name];
  if (!addon) throw new Error(`Pack ${pack.asset.id}-${pack.asset.version} has no add-on called ${name}.`);
  if (addonInstalled(pack, name)) return;
  const archive = path.join(home, 'downloads', `${addon.sha256}.tar.zst`);
  if (!fs.existsSync(archive)) await downloadVerified(addon.url, addon.sha256, addon.bytes, archive, progress);
  const staging = path.join(pack.dir, `.addon-${name}.unpacking`);
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    await unpackZst(archive, staging);
    for (const folder of addon.folders) {
      const from = path.join(staging, 'engine', folder);
      if (!fs.existsSync(from)) throw new Error(`${addon.url} holds no engine/${folder}.`);
    }
    for (const folder of addon.folders) {
      const to = path.join(pack.engineDir, folder);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(path.join(staging, 'engine', folder), to);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(pack.dir, `.addon-${name}`), addon.sha256);
  fs.rmSync(archive, { force: true });
}
