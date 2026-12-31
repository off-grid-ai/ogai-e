import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { extract } from 'tar';
import { downloadVerified } from './packs.js';
import { quietEnv } from './reports-off.js';
import { startsOnThisSystem, type EngineFolder } from './lemonade.js';

/**
 * The MLX route on Apple Silicon. Lemonade runs MLX models with mlx_lm.server from a Python environment of its own,
 * but OGAI-E starts it with no_fetch_executables (programs come only from the checked pack), so Lemonade never
 * builds that environment and every MLX model was refused. Here OGAI-E builds it once, the same way Lemonade would:
 * uv at the version and SHA-256 the pack pins (resources/uv.json), Python 3.12, and mlx-lm at the pack's pin
 * (resources/backend_versions.json). Then it writes Lemonade's own records (active.json, lemonade-ready.json), so
 * Lemonade sees mlx:metal installed and starts it like any other engine.
 */

interface UvPin {
  version: string;
  url: string;
  sha256: string;
  size: number;
}

export interface MlxPins {
  uv: UvPin;
  /** e.g. mlx-lm-0.32.2 */
  pin: string;
}

/** The pack's uv and mlx-lm pins, or undefined when this pack carries no MLX backend (not a Mac pack). */
export function mlxPins(folder: EngineFolder): MlxPins | undefined {
  try {
    const res = path.join(folder.dir, 'resources');
    const uv = (JSON.parse(fs.readFileSync(path.join(res, 'uv.json'), 'utf8')) as Record<string, UvPin>).uv_macos_arm64;
    const versions = JSON.parse(fs.readFileSync(path.join(res, 'backend_versions.json'), 'utf8')) as {
      mlx?: { metal?: string };
    };
    const pin = versions.mlx?.metal;
    if (!uv?.url || !/^[a-f0-9]{64}$/.test(uv.sha256) || !pin || !/^mlx-lm-[\d.]+$/.test(pin)) return undefined;
    return { uv, pin };
  } catch {
    return undefined;
  }
}

/** Whether MLX runs on this computer: a Mac with an Apple chip, on macOS 15 or later. */
export const mlxRunsHere = (): boolean =>
  process.platform === 'darwin' && process.arch === 'arm64' && startsOnThisSystem('mlx');

/** Lemonade's store for one Python backend: <cache>/bin/<recipe>/<backend>. */
export const mlxStore = (cacheDir: string): string => path.join(cacheDir, 'bin', 'mlx', 'metal');

/** The Python of one of Lemonade's environments, which keep it in `venv` (python_env.cpp, env_python). */
const envPython = (env: string): string => path.join(env, 'venv', 'bin', 'python');

/** True when Lemonade would find mlx:metal installed at this pin. */
export function mlxReady(cacheDir: string, pin: string): boolean {
  const store = mlxStore(cacheDir);
  try {
    const active = JSON.parse(fs.readFileSync(path.join(store, 'active.json'), 'utf8')) as {
      id?: string;
      env?: string;
    };
    if (active.id !== pin || !active.env) return false;
    const env = path.join(store, 'envs', active.env);
    const ready = JSON.parse(fs.readFileSync(path.join(env, 'lemonade-ready.json'), 'utf8')) as { id?: string };
    return ready.id === pin && fs.existsSync(envPython(env));
  } catch {
    return false;
  }
}

/** The folder of the mlx-lm Lemonade runs, once it is set up. */
export function mlxLibrary(cacheDir: string, pin: string): string | undefined {
  if (!mlxReady(cacheDir, pin)) return undefined;
  const store = mlxStore(cacheDir);
  const { env } = JSON.parse(fs.readFileSync(path.join(store, 'active.json'), 'utf8')) as { env: string };
  const lib = path.join(store, 'envs', env, 'venv', 'lib');
  return fs
    .readdirSync(lib)
    .map(python => path.join(lib, python, 'site-packages', 'mlx_lm'))
    .find(folder => fs.existsSync(folder));
}

function run(program: string, args: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (chunk: Buffer): void => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve();
      else {
        log(tail);
        reject(
          new Error(
            `${path.basename(program)} ${args[0]} failed (exit ${code}): ${tail.split('\n').slice(-3).join(' ')}`
          )
        );
      }
    });
  });
}

/**
 * Build the MLX environment if it is not there yet. Safe to call often: it returns at once when ready, and
 * concurrent callers share one build. `progress` hears how far it is, 0 to 100.
 */
let building: Promise<void> | undefined;
export function ensureMlxEnv(
  folder: EngineFolder,
  cacheDir: string,
  log: (line: string) => void = () => {},
  progress: (percent: number) => void = () => {}
): Promise<void> {
  const pins = mlxPins(folder);
  if (!pins) return Promise.reject(new Error('This engine pack has no MLX backend.'));
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    return Promise.reject(new Error('MLX runs on Apple Silicon Macs only.'));
  }
  if (!mlxRunsHere()) return Promise.reject(new Error('MLX needs macOS 15 or later.'));
  if (mlxReady(cacheDir, pins.pin)) return Promise.resolve();
  building ??= buildMlxEnv(pins, cacheDir, log, progress).finally(() => (building = undefined));
  return building;
}

async function buildMlxEnv(
  { uv, pin }: MlxPins,
  cacheDir: string,
  log: (line: string) => void,
  progress: (percent: number) => void
): Promise<void> {
  const started = Date.now();
  log(`Setting up MLX (${pin}) for Apple Silicon, once...`);
  const tools = path.join(cacheDir, 'bin', 'uv', uv.version);
  const uvBin = path.join(tools, 'uv');
  if (!fs.existsSync(uvBin)) {
    const archive = path.join(cacheDir, 'bin', '.downloads', `uv-${uv.version}`, path.basename(uv.url));
    if (!fs.existsSync(archive)) await downloadVerified(uv.url, uv.sha256, uv.size, archive);
    const staging = `${tools}.staging`;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    // The archive holds uv-aarch64-apple-darwin/{uv,uvx}.
    await extract({ file: archive, cwd: staging, strip: 1 });
    if (!fs.existsSync(path.join(staging, 'uv'))) throw new Error(`${uv.url} holds no uv program.`);
    fs.rmSync(tools, { recursive: true, force: true });
    fs.renameSync(staging, tools);
  }
  const store = mlxStore(cacheDir);
  const envName = pin;
  const envDir = path.join(store, 'envs', envName);
  const uvEnv = {
    ...quietEnv(),
    UV_CACHE_DIR: path.join(cacheDir, 'bin', 'uv', 'cache'),
    UV_PYTHON_INSTALL_DIR: path.join(cacheDir, 'bin', 'uv', 'python'),
    UV_NO_CONFIG: '1'
  };
  fs.rmSync(envDir, { recursive: true, force: true });
  fs.mkdirSync(envDir, { recursive: true });
  progress(5);
  await run(
    uvBin,
    ['venv', '--python', '3.12', '--python-preference', 'only-managed', path.join(envDir, 'venv')],
    uvEnv,
    log
  );
  const python = envPython(envDir);
  progress(15);
  await run(uvBin, ['pip', 'install', '--python', python, `mlx-lm==${pin.slice('mlx-lm-'.length)}`], uvEnv, log);
  progress(90);
  await run(
    python,
    ['-I', '-c', "import mlx.core as mx, mlx_lm; assert mx.metal.is_available(), 'no Metal GPU'"],
    uvEnv,
    log
  );
  fs.writeFileSync(path.join(envDir, 'lemonade-ready.json'), JSON.stringify({ id: pin }, null, 2) + '\n');
  fs.writeFileSync(path.join(store, 'active.json'), JSON.stringify({ id: pin, env: envName }, null, 2) + '\n');
  fs.writeFileSync(path.join(store, 'version.txt'), pin + '\n');
  progress(100);
  log(`MLX is ready in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
