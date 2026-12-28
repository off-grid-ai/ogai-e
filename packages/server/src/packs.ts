import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import zlib from 'node:zlib';
import { x as untar } from 'tar';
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

/** The manifest shipped beside this package (packs.json), or one given by path. */
export function readManifest(file: string): PackManifest {
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as PackManifest;
  if (manifest.schemaVersion !== 1 || typeof manifest.packs !== 'object') {
    throw new Error(`${file} is not an OGAI-E pack manifest.`);
  }
  for (const [key, pack] of Object.entries(manifest.packs)) {
    if (!/^[a-f0-9]{64}$/.test(pack.sha256) || !/^[A-Za-z0-9._-]+$/.test(`${pack.id}${pack.version}`)) {
      throw new Error(`${file}: pack ${key} has no valid id, version or SHA-256.`);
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
    const res = await fetch(url, { headers: size ? { range: `bytes=${size}-` } : {}, redirect: 'follow' });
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
      },
    });
    await pipeline(Readable.fromWeb(res.body as WebStream), count, fs.createWriteStream(part, { flags: 'a' }));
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
  await pipeline(fs.createReadStream(archive), zlib.createZstdDecompress(), untar({ cwd: dir, strict: true }));
}

/**
 * The pack for this machine, installed under `home`/engines: downloaded and checked on first run, reused after.
 * A pack counts as installed only once it was unpacked whole (its `.sha256` mark is written last).
 */
export async function ensurePack(asset: PackAsset, home: string, progress?: Progress): Promise<InstalledPack> {
  const dir = path.join(home, 'engines', `${asset.id}-${asset.version}`);
  const mark = path.join(dir, '.sha256');
  const installed = { asset, dir, engineDir: path.join(dir, 'engine') };
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === asset.sha256) return installed;
  const archive = path.join(home, 'downloads', `${asset.sha256}.tar.zst`);
  if (!fs.existsSync(archive)) await downloadVerified(asset.url, asset.sha256, asset.bytes, archive, progress);
  const staging = `${dir}.unpacking`;
  fs.rmSync(staging, { recursive: true, force: true });
  await unpackZst(archive, staging);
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
