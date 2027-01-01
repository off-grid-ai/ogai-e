// Downloads, checks, unpacks, tries, updates and removes the NVIDIA pack, and finds the engines in it. The app says where
// packs live and shows the status; nothing here knows a screen.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { NVIDIA_DRIVER_FLOORS, nvidiaDriverMeets } from '@ogai/router';
import { fetchFile, sha256Of } from '../download.js';
import { createDownloadRetry, downloadProblem, HttpFailure, StalledDownload } from '../download-retry.js';
import { engineCards } from '../lemonade.js';
import { parseNvidiaPackAsset, type NvidiaPackAsset, type NvidiaPackStatus } from './pack-asset.js';

const run = promisify(execFile);

/** A download that receives nothing for this long is given up and resumed. */
const STALL_MS = 60_000;
/** How often the download's progress is told. */
const PROGRESS_MS = 250;
/** Room left on the drive after the install, so the pack never fills it. */
const SPACE_MARGIN_BYTES = 1024 ** 3;
/** The pack the store's signed index names, kept beside the packs. Without one, the pack the app was built with is used. */
const LIVE_FILE = 'live.json';
/** Written last: a folder without it is never used. */
const MARK = 'verified.sha256';
const KEV = 'kev-runtime';

export interface NvidiaPackOptions {
  /** Where packs live, newest place first. A new pack goes in the first; one already in another is still found. */
  folders: () => string[];
  /** The manifest the app was built with, which pins a pack for each platform; null when it has none. */
  manifest: () => string | null;
  /** NVIDIA's driver here. An unreadable version is null or 'unknown', and is not held against the person. */
  driver: () => { present: boolean; version: string | null };
  /** Whether the system says it is online. */
  online?: () => boolean;
  /** Hears which pack's `bin` the engines run from now, or null for none. */
  use?: (bin: string | null) => void;
  platform?: NodeJS.Platform;
  arch?: string;
}

const program = (name: string, platform: NodeJS.Platform): string => (platform === 'win32' ? `${name}.exe` : name);

/** The engines in a pack's `bin`, as `serve({ programs })` takes them: chat's, Whisper's and the picture one. */
export function nvidiaPrograms(
  bin: string | null | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, Record<string, string>> {
  if (!bin) return {};
  // The Windows pack keeps Whisper for NVIDIA in a folder without the suffix.
  const folders = { llama: ['llama-cuda'], whisper: ['whisper-cuda', 'whisper'], sd: ['sd-cuda'] };
  const programs: Record<string, Record<string, string>> = {};
  for (const [name, places] of Object.entries(folders)) {
    const cuda = places.map(place => path.join(bin, place, program(`${name}-server`, platform))).find(fs.existsSync);
    if (cuda) programs[name] = { cuda };
  }
  return programs;
}

const packName = (asset: NvidiaPackAsset): string => `cuda-${asset.version}-${asset.sha256.slice(0, 12)}`;

const namesIn = (folder: string): string[] => {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
};

function freeBytes(dir: string): number | null {
  // The pack's folder may not be there yet; its drive is.
  let at = dir;
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  try {
    const stat = fs.statfsSync(at);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/** Space the rest of the download, the extracted files and a margin need. */
function neededBytes(asset: NvidiaPackAsset, archive: string): number {
  const partial = fs.existsSync(archive) ? Math.min(fs.statSync(archive).size, asset.bytes) : 0;
  return asset.bytes - partial + (asset.extractedBytes ?? asset.bytes * 2) + SPACE_MARGIN_BYTES;
}

/** Windows ships bsdtar in System32; a GNU tar earlier on PATH (Git for Windows) reads "C:\…" as a remote host. */
function tarCommand(): string {
  if (process.platform !== 'win32') return 'tar';
  const system = path.join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(system) ? system : 'tar';
}

function failureMessage(error: unknown): string {
  const known = downloadProblem(error);
  if (known) return known;
  if (error instanceof HttpFailure) return `The download failed (HTTP ${error.status}). Try again.`;
  return error instanceof Error ? error.message : String(error);
}

export class NvidiaPack {
  private controller: AbortController | null = null;
  private task: Promise<void> | null = null;
  private phase: NvidiaPackStatus['phase'] | null = null;
  private downloadedBytes = 0;
  private error: string | undefined;
  private waiting: string | undefined;
  private device: string | undefined;
  private changed: ((status: NvidiaPackStatus) => void) | undefined;
  private readonly installed = new Set<() => void>();

  constructor(private readonly options: NvidiaPackOptions) {}

  /** The platform there is a pack for, or null. It carries x64 engines only. */
  private get platform(): 'win32' | 'linux' | null {
    const { platform = process.platform, arch = process.arch } = this.options;
    return arch === 'x64' && (platform === 'win32' || platform === 'linux') ? platform : null;
  }

  private get liveFile(): string {
    return path.join(this.options.folders().at(-1)!, LIVE_FILE);
  }

  private liveAsset(): NvidiaPackAsset | null {
    const { platform } = this;
    if (!platform) return null;
    try {
      return parseNvidiaPackAsset(JSON.parse(fs.readFileSync(this.liveFile, 'utf8')), platform);
    } catch {
      return null;
    }
  }

  private builtInAsset(): NvidiaPackAsset | null {
    const { platform } = this;
    const file = this.options.manifest();
    if (!platform || !file) return null;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        schemaVersion?: number;
        cuda: Record<string, unknown>;
      };
      return manifest.schemaVersion === 1 ? parseNvidiaPackAsset(manifest.cuda[platform], platform) : null;
    } catch {
      return null;
    }
  }

  private asset(): NvidiaPackAsset | null {
    return this.liveAsset() ?? this.builtInAsset();
  }

  private minDriver(asset: NvidiaPackAsset): string {
    return asset.minDriver ?? NVIDIA_DRIVER_FLOORS.cuda12[this.platform!];
  }

  /** A known driver below the pack's floor. */
  private driverTooOld(asset: NvidiaPackAsset): string | null {
    const { version } = this.options.driver();
    if (!version || version === 'unknown') return null;
    return nvidiaDriverMeets(version, this.minDriver(asset)) ? null : version;
  }

  private installedBin(asset: NvidiaPackAsset): string | null {
    for (const folder of this.options.folders()) {
      const root = path.join(folder, packName(asset));
      try {
        if (fs.readFileSync(path.join(root, MARK), 'utf8').trim() !== asset.sha256.toLowerCase()) continue;
        const bin = path.join(root, 'bin');
        if (fs.statSync(bin).isDirectory()) return bin;
      } catch {
        // Not installed here.
      }
    }
    return null;
  }

  /** A verified pack older than the current one, which keeps working until the current one is in. */
  private previous(): { bin: string; version: string } | null {
    for (const folder of this.options.folders()) {
      // Newest version first, by number (12.10 after 12.9); a hash in either case names a pack.
      const packs = namesIn(folder)
        .filter(name => /^cuda-.+-[a-f0-9]{12}$/i.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const name of packs) {
        const bin = path.join(folder, name, 'bin');
        if (fs.existsSync(path.join(folder, name, MARK)) && fs.existsSync(bin))
          return { bin, version: name.slice('cuda-'.length, -13) };
      }
    }
    return null;
  }

  private activeBin(asset: NvidiaPackAsset | null): string | null {
    // A pack folder left on a machine the pack has no engines for (arm64, macOS) is never used.
    if (!this.platform) return null;
    return (asset && this.installedBin(asset)) ?? this.previous()?.bin ?? null;
  }

  /** The `bin` of the pack in use, also before `activate`. */
  get bin(): string | null {
    return this.activeBin(this.asset());
  }

  /** Folders that may hold the Python that Kev models run on, besides the active pack: what an older pack left here when
   *  a newer one came without it, and a pack that is still waiting to be removed. */
  kevRuntimes(): string[] {
    if (!this.platform) return [];
    return this.options.folders().flatMap(folder => [
      path.join(folder, KEV),
      ...namesIn(folder)
        .filter(name => fs.existsSync(path.join(folder, name, MARK)))
        .map(name => path.join(folder, name, 'bin', KEV))
    ]);
  }

  /** Kev's Python is 7 GB, and a newer pack may come without it: it moves out of a pack before that is removed. */
  private keepKev(folder: string, pack: string, activeBin: string | null): void {
    const from = path.join(pack, 'bin', KEV);
    if (!fs.existsSync(path.join(pack, MARK)) || !fs.existsSync(from)) return;
    if (activeBin && fs.existsSync(path.join(activeBin, KEV))) return;
    if (this.options.folders().some(place => fs.existsSync(path.join(place, KEV)))) return;
    fs.renameSync(from, path.join(folder, KEV));
  }

  /** Delete packs other than the active one and the current one's unfinished download. Runs before any engine starts, so
   *  no file in them is in use. */
  private prune(asset: NvidiaPackAsset | null, bin: string | null): void {
    const keep = [bin && path.basename(path.dirname(bin)), asset && packName(asset)];
    const kept = (entry: string): boolean =>
      keep.some(name => name && (entry === name || entry.startsWith(`${name}.`)));
    for (const folder of this.options.folders()) {
      for (const entry of namesIn(folder)) {
        if (!entry.startsWith('cuda-') || kept(entry)) continue;
        try {
          const target = path.join(folder, entry);
          // When it can't be moved, the pack stays for another try.
          this.keepKev(folder, target, bin);
          // The mark goes first, so a folder a locked file keeps half-deleted is never used again. An unfinished
          // download (`.tar.gz.part`) is a file and has no mark.
          if (fs.lstatSync(target).isDirectory()) fs.rmSync(path.join(target, MARK), { force: true });
          fs.rmSync(target, { recursive: true, force: true });
        } catch (error) {
          console.warn('[ogai-e] could not remove', entry, error);
        }
      }
    }
  }

  /** Use the installed pack, and remove the ones it replaced. For when the app starts, before its engines do. */
  activate(): void {
    const asset = this.asset();
    const bin = this.activeBin(asset);
    this.options.use?.(bin);
    if (this.task === null) this.prune(asset, bin);
  }

  /**
   * Record the pack the signed engine index names. A machine that already has an older pack gets the new one in the
   * background and keeps the old one until it is in; a machine without one still chooses to download it.
   */
  offer(asset: NvidiaPackAsset): void {
    if (!this.platform) return;
    if (this.liveAsset()?.sha256 !== asset.sha256) {
      const file = this.liveFile;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.partial`, `${JSON.stringify(asset, null, 2)}\n`);
      fs.renameSync(`${file}.partial`, file);
      this.publish();
    }
    if (!this.installedBin(asset) && this.previous() && this.options.driver().present && !this.driverTooOld(asset))
      this.start();
  }

  private target(asset: NvidiaPackAsset): { folder: string; root: string; archive: string } {
    const folder = this.options.folders()[0];
    const root = path.join(folder, packName(asset));
    return { folder, root, archive: `${root}.tar.gz.part` };
  }

  status(): NvidiaPackStatus {
    const asset = this.asset();
    if (!asset) return { phase: 'unavailable', bytes: 0, downloadedBytes: 0 };
    const { present, version } = this.options.driver();
    if (!present) return { phase: 'not-needed', bytes: 0, downloadedBytes: 0 };
    const driver = version ? { driver: version } : {};
    if (this.installedBin(asset))
      return {
        phase: 'installed',
        bytes: asset.bytes,
        downloadedBytes: asset.bytes,
        version: asset.version,
        ...(this.device ? { device: this.device } : {}),
        ...driver
      };
    // The newer pack downloads in the background while the older one keeps CUDA running.
    const previous = this.previous();
    if (previous) return { phase: 'installed', bytes: 0, downloadedBytes: 0, version: previous.version, ...driver };
    const tooOld = this.driverTooOld(asset);
    if (tooOld)
      return {
        phase: 'driver-too-old',
        bytes: asset.bytes,
        downloadedBytes: 0,
        version: asset.version,
        driver: tooOld,
        minDriver: this.minDriver(asset)
      };
    const { folder, archive } = this.target(asset);
    const free = freeBytes(folder);
    // After a restart, a part already on disk shows as a paused download, not a fresh one.
    const onDisk = this.phase === null && fs.existsSync(archive) ? Math.min(fs.statSync(archive).size, asset.bytes) : 0;
    return {
      phase: this.phase ?? (onDisk > 0 ? 'paused' : 'available'),
      bytes: asset.bytes,
      downloadedBytes: this.phase === null ? onDisk : this.downloadedBytes,
      version: asset.version,
      needBytes: neededBytes(asset, archive),
      ...(free === null ? {} : { freeBytes: free }),
      ...driver,
      ...(this.error ? { error: this.error } : {}),
      ...(this.waiting ? { waiting: this.waiting } : {})
    };
  }

  /** Who hears every change of the status. One at a time: the app passes it on to its windows. */
  onChanged(callback: (status: NvidiaPackStatus) => void): void {
    this.changed = callback;
  }

  /** Called once a pack is installed and in use, so that whatever runs on it loads again. */
  onInstalled(listener: () => void): () => void {
    this.installed.add(listener);
    return () => this.installed.delete(listener);
  }

  private publish(): void {
    this.changed?.(this.status());
  }

  private setPhase(next: NvidiaPackStatus['phase']): void {
    this.phase = next;
    this.publish();
  }

  private async download(asset: NvidiaPackAsset, archive: string, signal: AbortSignal): Promise<void> {
    let toldAt = Date.now();
    await fetchFile(asset.url, asset.bytes, archive, {
      signal,
      stallMs: STALL_MS,
      retry: createDownloadRetry(this.options.online ?? (() => true)),
      onBytes: onDisk => {
        this.downloadedBytes = onDisk;
        if (Date.now() - toldAt < PROGRESS_MS && onDisk !== asset.bytes) return;
        this.publish();
        toldAt = Date.now();
      },
      onWaiting: why => {
        this.waiting = why;
        this.publish();
      }
    });
  }

  private async fetchPack(asset: NvidiaPackAsset, signal: AbortSignal): Promise<void> {
    const { folder, root, archive } = this.target(asset);
    fs.mkdirSync(folder, { recursive: true });
    const free = freeBytes(folder);
    const need = neededBytes(asset, archive);
    if (free !== null && free < need) {
      const gb = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);
      throw new Error(`Needs ${gb(need)} GB free on this drive; it has ${gb(free)} GB.`);
    }
    await this.download(asset, archive, signal);
    // Pause stops the check, the unpack and the install too, not only the download.
    signal.throwIfAborted();

    this.setPhase('verifying');
    if (fs.statSync(archive).size !== asset.bytes || (await sha256Of(archive)) !== asset.sha256.toLowerCase()) {
      fs.rmSync(archive, { force: true });
      this.downloadedBytes = 0;
      throw new Error('The download was damaged. Download it again.');
    }

    signal.throwIfAborted();
    this.setPhase('installing');
    const staging = `${root}.staging`;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    try {
      await this.unpack(archive, staging, signal);
      signal.throwIfAborted();
      this.setPhase('testing');
      const device = await this.cardFor(path.join(staging, 'bin'));
      if (!device)
        throw new Error('The GPU did not start with these files. Update your NVIDIA driver, then try again.');

      signal.throwIfAborted();
      fs.writeFileSync(path.join(staging, MARK), `${asset.sha256.toLowerCase()}\n`);
      fs.rmSync(root, { recursive: true, force: true });
      fs.renameSync(staging, root);
      fs.rmSync(archive, { force: true });
      this.device = device;
      this.activate();
      // Engines read the pack the next time they start; whoever runs them moves onto it now.
      for (const listener of this.installed) listener();
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  /** Unpacks the archive and checks that the pack is whole. It stays until the install succeeds, so a retry installs
   *  again without downloading again. */
  private async unpack(archive: string, staging: string, signal: AbortSignal): Promise<void> {
    try {
      // A program of its own, and no time limit: 7 GB extracts slowly on some disks.
      await run(tarCommand(), ['--no-same-owner', '-xzf', archive, '-C', staging], {
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        signal
      });
    } catch {
      signal.throwIfAborted();
      throw new Error('Could not install the files. Try again.');
    }
    const bin = path.join(staging, 'bin');
    if (!nvidiaPrograms(bin, this.platform!).llama)
      throw new Error('The performance pack is missing its CUDA chat engine.');
    const speech = ['libcublasLt.so.13', 'libcudnn.so.9'].map(name => path.join(bin, 'onnx-cuda', name));
    if (this.platform === 'linux' && !speech.every(fs.existsSync))
      throw new Error('The performance pack is missing its CUDA speech libraries.');
  }

  /** The graphics card the pack's chat engine starts on, or null when it starts on none. */
  private async cardFor(bin: string): Promise<string | null> {
    const [card] = (await engineCards(nvidiaPrograms(bin, this.platform!).llama.cuda, 'llama', 'cuda')).cards;
    return card ? card.name || 'NVIDIA GPU' : null;
  }

  /** Download and install the pack, or carry on with a paused one. */
  start(): NvidiaPackStatus {
    const asset = this.asset();
    if (!asset || !this.options.driver().present || this.installedBin(asset) || this.driverTooOld(asset))
      return this.status();
    if (this.task !== null) return this.status();
    this.error = undefined;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.setPhase('downloading');
    this.task = this.fetchPack(asset, signal)
      .then(() => {
        this.phase = 'installed';
      })
      .catch((error: unknown) => {
        if (signal.aborted) {
          this.phase = 'paused';
          return;
        }
        this.phase = error instanceof StalledDownload ? 'paused' : 'failed';
        this.error = failureMessage(error);
      })
      .finally(() => {
        this.controller = null;
        this.task = null;
        this.waiting = undefined;
        this.publish();
      });
    return this.status();
  }

  pause(): NvidiaPackStatus {
    this.controller?.abort(new Error('Download paused'));
    return this.status();
  }
}
