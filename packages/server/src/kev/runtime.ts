// Kev's Python, with PyTorch or MLX: in the engine pack where the pack has room for it, else fetched once.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { hasNvidia } from '../machine.js';
import { downloadVerified, type Progress } from '../packs.js';
import { shippedFile } from '../shipped.js';

const run = promisify(execFile);

interface Fetched {
  url: string;
  sha256: string;
  bytes: number;
  version: string;
  /** Offered only to a computer with an NVIDIA card: PyTorch's CUDA build is of no use to any other. */
  requires?: 'nvidia';
}

const PYTHON = process.platform === 'win32' ? ['python', 'python.exe'] : ['python', 'bin', 'python3'];

/** The Python in the first of these `kev-runtime` folders that has one, for an app that keeps some outside the engines. */
export const kevPythonIn = (runtimes: readonly string[]): string | undefined =>
  runtimes.map(folder => path.join(folder, ...PYTHON)).find(python => fs.existsSync(python));

export interface KevSource {
  /** Kev's Python, kept outside the engine folder, such as in an NVIDIA pack the app downloaded. */
  python?: string;
  /** A list of runtimes to fetch other than the kev/runtimes.json shipped with this package. */
  runtimes?: string;
  /** Whether this computer has an NVIDIA card, for an app that knows. Left out, OGAI-E looks for the driver. */
  nvidia?: boolean;
}

/** MLX, which runs Kev on a Mac, needs macOS 14: Darwin 23. */
const systemRunsKev = (): boolean => process.platform !== 'darwin' || Number(os.release().split('.')[0]) >= 23;

export class KevRuntime {
  private fetching: Promise<string> | undefined;
  private readonly offer: Fetched | undefined;

  constructor(
    /** The engine folder, which may carry it as bin/kev-runtime. */
    private readonly engineDir: string,
    /** Where a fetched one is kept. */
    private readonly home: string,
    private readonly source: KevSource = {}
  ) {
    // What can be fetched, by `${platform}-${arch}`.
    const list = source.runtimes ? fs.readFileSync(source.runtimes) : shippedFile('kev/runtimes.json');
    const all = JSON.parse(list.toString('utf8')) as Record<string, Fetched | undefined>;
    const offer = all[`${process.platform}-${process.arch}`];
    this.offer = offer?.requires === 'nvidia' && !(source.nvidia ?? hasNvidia()) ? undefined : offer;
  }

  private folder({ version, sha256 }: Fetched): string {
    return path.join(this.home, `${version}-${sha256.slice(0, 12)}`);
  }

  /** Its Python when it is here. */
  here(): string | undefined {
    const packed = [this.source.python, path.join(this.engineDir, 'bin', 'kev-runtime', ...PYTHON)];
    const found = packed.find(python => python !== undefined && fs.existsSync(python));
    if (found) return found;
    const { offer } = this;
    if (!offer) return undefined;
    const folder = this.folder(offer);
    const python = path.join(folder, 'kev-runtime', ...PYTHON);
    const mark = path.join(folder, 'verified.sha256');
    const whole = fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === offer.sha256;
    return whole && fs.existsSync(python) ? python : undefined;
  }

  /** Whether this computer can run Kev: it is here, or it can be fetched. */
  get available(): boolean {
    return systemRunsKev() && Boolean(this.offer ?? this.here());
  }

  /** How many bytes there still are to fetch before Kev can run. */
  get toFetch(): number {
    return this.here() ? 0 : (this.offer?.bytes ?? 0);
  }

  /** Its Python, fetched first when it has to be. Callers at the same time share one download. */
  async ready(progress?: Progress, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const here = this.here();
    if (here) return here;
    const { offer } = this;
    if (!offer) throw Object.assign(new Error('Kev models do not run on this computer.'), { status: 501 });
    const mine = !this.fetching;
    this.fetching ??= this.fetch(offer, progress, signal).finally(() => (this.fetching = undefined));
    try {
      return await this.fetching;
    } catch (error) {
      // Whoever started it left. The part that is here is kept, so this goes on from there.
      if (!mine && error instanceof Error && error.name === 'AbortError') return this.ready(progress, signal);
      throw error;
    }
  }

  private async fetch(offer: Fetched, progress?: Progress, signal?: AbortSignal): Promise<string> {
    const folder = this.folder(offer);
    const archive = `${folder}.tar.gz`;
    await downloadVerified(offer.url, offer.sha256, offer.bytes, archive, progress, signal);
    const staging = `${folder}.unpacking`;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    try {
      await run('tar', ['-xzf', archive, '-C', staging], { timeout: 600_000, windowsHide: true });
      const python = path.join(staging, 'kev-runtime', ...PYTHON);
      if (!fs.existsSync(python)) throw new Error(`${offer.url} holds no Python.`);
      // Written last: a folder without it is never used.
      fs.writeFileSync(path.join(staging, 'verified.sha256'), `${offer.sha256}\n`);
      fs.rmSync(folder, { recursive: true, force: true });
      fs.renameSync(staging, folder);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(archive, { force: true });
    }
    // An older one is of no use to this version.
    for (const name of fs.readdirSync(this.home))
      if (name !== path.basename(folder)) fs.rmSync(path.join(this.home, name), { recursive: true, force: true });
    return path.join(folder, 'kev-runtime', ...PYTHON);
  }
}

/** Where a server that keeps its things in `home` keeps a fetched one. */
export const kevHome = (home: string): string => path.join(home, 'kev-runtime');

/**
 * How many bytes adding a first Kev model will fetch here, for an app that says how big a download is. `home` is the
 * folder the server is given.
 */
export const kevToFetch = (engineDir: string, home: string, source?: KevSource): number =>
  new KevRuntime(engineDir, kevHome(home), source).toFetch;

/** Whether Kev models run on this computer with these engines. */
export const kevRunsHere = (engineDir: string, source?: KevSource): boolean =>
  new KevRuntime(engineDir, '', source).available;
