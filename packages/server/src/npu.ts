// Chat on the Intel NPU. It compiles a model the first time it loads one: 8 minutes for Llama 3.2 1B on a Lunar Lake
// laptop, 4.6 s from the cache after. So that first load runs on its own at low priority, with the flags the model will
// load with; until it is done the next chip answers and says why. One compile runs at a time, one someone waits for goes
// before those done ahead of time, and a failed one is kept and reported.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { INTEL_NPU_DRIVER_FLOOR, compareDriverVersions, loadFailure } from '@ogai/router';
import { freePort } from './lemonade.js';
import { quietEnv } from './reports-off.js';

const run = promisify(execFile);

export const INTEL_NPU = 'intel-npu';

/** What the engine loads: the files, and the options the engine service is given for them. */
export interface NpuLoad {
  main: string;
  options: Record<string, string | number>;
}

/** A compile takes about 8 minutes; one that takes this long never ends. */
const COMPILE_WITHIN_MS = 30 * 60_000;
const LOOK_EVERY_MS = 1000;
/** The flags that shape the compiled model: another value is another compile. */
const SHAPING = new Set(['-b', '-ub', '--flash-attn', '--cache-type-k', '--cache-type-v', '--parallel']);

/** OpenVINO's own settings: run on the NPU, and keep what it compiled. Only its build of llama.cpp reads them. */
export function npuEnv(cacheDir: string): NodeJS.ProcessEnv {
  return { GGML_OPENVINO_DEVICE: 'NPU', GGML_OPENVINO_COMPILED_MODEL_CACHE_DIR: cacheDir };
}

/** Windows lists the NPU as a COMPUTEACCELERATOR device, with a driver version of four numbers. */
const DRIVER_QUERY =
  'Get-CimInstance Win32_PnPSignedDriver -Filter "DeviceClass=\'COMPUTEACCELERATOR\'" | ' +
  "Where-Object { $_.Manufacturer -match 'Intel' } | ForEach-Object { $_.DriverVersion }";

/** The Intel NPU's driver version, or null where there is no Intel NPU. */
export async function intelNpuDriver(): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const powershell = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const asked = ['-NoProfile', '-NonInteractive', '-Command', DRIVER_QUERY];
    const { stdout } = await run(powershell, asked, { timeout: 15_000, windowsHide: true });
    return stdout.split(/\s+/).find(word => /^\d+(?:\.\d+){3}$/.test(word)) ?? null;
  } catch {
    return null;
  }
}

export interface NpuOptions {
  /** llama-server built with OpenVINO. Without one there is no NPU to use. */
  program?: string;
  /** Where OpenVINO keeps what it compiled. */
  cacheDir: string;
  env: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  /** Reads the NPU driver's version; null where there is no NPU. */
  driver?: () => Promise<string | null>;
  lookEveryMs?: number;
}

interface Compile {
  key: string;
  load: NpuLoad;
  awaited: boolean;
  done: Promise<void>;
  finish: () => void;
}

export class IntelNpu {
  private queue: Compile[] = [];
  private running?: Compile;
  private child?: ChildProcess;
  private stopped = false;
  private readonly failures = new Map<string, string>();

  constructor(private readonly options: NpuOptions) {}

  /** Why no model can run on it here, or undefined when one can. Read each time: a driver can be updated. */
  async missing(): Promise<string | undefined> {
    const { program, driver = intelNpuDriver } = this.options;
    if (!program || !fs.existsSync(program)) return 'These engines have no build for the Intel NPU.';
    const version = await driver();
    if (!version) return 'This computer has no Intel NPU, or no driver for it.';
    if (compareDriverVersions(version, INTEL_NPU_DRIVER_FLOOR) < 0)
      return `The Intel NPU driver is ${version}. Update it to ${INTEL_NPU_DRIVER_FLOOR} or later.`;
    return undefined;
  }

  /**
   * Why the NPU can't take this load yet, or undefined when it can. Starts the compile it needs. With `wait` it
   * returns only once the compile is over, for a load that may go nowhere else.
   */
  async notReady(load: NpuLoad, wait: boolean, left?: AbortSignal): Promise<string | undefined> {
    const key = compileKey(load);
    if (this.ready(key)) return undefined;
    if (!this.failures.has(key)) {
      const compile = this.compile(key, load, true);
      if (!wait) return 'compiling (first use, ~8 min)';
      await Promise.race([compile.done, gone(left)]);
      left?.throwIfAborted();
      if (this.ready(key)) return undefined;
    }
    return `NPU compile failed: ${this.failures.get(key) ?? 'it was stopped'}`;
  }

  /** Compile ahead of time, so the first load on the NPU is quick. */
  async prepare(load: NpuLoad): Promise<void> {
    if (await this.missing()) return;
    const key = compileKey(load);
    if (!this.ready(key) && !this.failures.has(key)) this.compile(key, load, false);
  }

  /** Stop what is compiling and all that waits. None of it counts as failed. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const waiting of this.queue.splice(0)) waiting.finish();
    this.child?.kill();
    await this.running?.done;
  }

  private marker(key: string): string {
    return path.join(this.options.cacheDir, 'ready', `${key}.json`);
  }

  private ready(key: string): boolean {
    return fs.existsSync(this.marker(key));
  }

  private compile(key: string, load: NpuLoad, awaited: boolean): Compile {
    if (this.running?.key === key) return this.running;
    const waiting = this.queue.find(other => other.key === key);
    if (waiting) {
      waiting.awaited ||= awaited;
      return waiting;
    }
    let finish = (): void => {};
    const done = new Promise<void>(resolve => (finish = resolve));
    const compile = { key, load, awaited, done, finish };
    if (this.stopped) finish();
    else {
      this.queue.push(compile);
      this.next();
    }
    return compile;
  }

  private next(): void {
    if (this.running || !this.queue.length) return;
    const first = Math.max(
      0,
      this.queue.findIndex(({ awaited }) => awaited)
    );
    const [compile] = this.queue.splice(first, 1);
    this.running = compile;
    void this.run(compile.load)
      .then(
        () => this.record(compile),
        (error: Error) => {
          if (this.stopped) return;
          this.failures.set(compile.key, error.message);
          this.options.log?.(`[npu] ${path.basename(compile.load.main)}: ${error.message}`);
        }
      )
      .finally(() => {
        this.running = undefined;
        compile.finish();
        this.next();
      });
  }

  /** The mark that says a model is compiled. It is kept with the compiled models, and lasts as long as they do. */
  private record({ key, load }: Compile): void {
    fs.mkdirSync(path.dirname(this.marker(key)), { recursive: true });
    fs.writeFileSync(this.marker(key), JSON.stringify({ model: path.basename(load.main), at: new Date() }));
  }

  /** Load the model once in a server of its own, and stop it as soon as it is ready. Throws with the reason. */
  private async run({ main, options }: NpuLoad): Promise<void> {
    const { program, cacheDir, env, lookEveryMs = LOOK_EVERY_MS } = this.options;
    if (!program) throw new Error('These engines have no build for the Intel NPU.');
    fs.mkdirSync(cacheDir, { recursive: true });
    const port = await freePort();
    if (this.stopped) throw new Error('It was stopped.');
    const child = spawn(program, ['-m', main, '--host', '127.0.0.1', '--port', String(port), ...flagsOf(options)], {
      cwd: path.dirname(program),
      env: { ...quietEnv(env), ...npuEnv(cacheDir) },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true
    });
    this.child = child;
    let said = '';
    child.stderr.on('data', (chunk: Buffer) => (said = (said + chunk.toString()).slice(-64 * 1024)));
    const ended = new Promise<void>(resolve => {
      child.once('close', () => resolve());
      child.once('error', error => {
        said += `\n${error.message}`;
        resolve();
      });
    });
    let over = false;
    void ended.then(() => (over = true));
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // It compiles at normal priority where the system refuses another.
    }
    const until = Date.now() + COMPILE_WITHIN_MS;
    let compiled = false;
    while (!over && !compiled && Date.now() < until) {
      await Promise.race([ended, new Promise(resolve => setTimeout(resolve, lookEveryMs))]);
      compiled = !over && (await healthy(port));
    }
    const late = !over && !compiled;
    child.kill();
    await ended;
    this.child = undefined;
    if (late) throw new Error('The compile did not finish in time.');
    if (!compiled) throw new Error(loadFailure(said)?.reason ?? lastLine(said) ?? 'The engine stopped.');
    if (!holdsCompiled(cacheDir)) throw new Error(`OpenVINO wrote no compiled model to ${cacheDir}.`);
  }
}

/** One key for a model's file and the shape it is compiled to. A file downloaded again is another file. */
function compileKey({ main, options }: NpuLoad): string {
  const { size, mtimeMs } = fs.statSync(main);
  const flags = flagsOf(options);
  const shape = flags.flatMap((flag, at) => (SHAPING.has(flag) || flag === '-c' ? [`${flag} ${flags[at + 1]}`] : []));
  const parts = [path.basename(main), size, Math.round(mtimeMs), shape.toSorted((a, b) => a.localeCompare(b))];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

/** llama-server's flags for the engine service's options, as the service itself writes them. */
function flagsOf({ ctx_size, parallel_requests, llamacpp_args = '' }: NpuLoad['options']): string[] {
  const chats = Number(parallel_requests ?? 1);
  return [
    ...(!ctx_size ? [] : ['-c', String(Number(ctx_size) * Math.max(1, chats))]),
    ...(chats > 0 ? ['--parallel', String(chats)] : []),
    ...String(llamacpp_args).split(' ').filter(Boolean)
  ];
}

/** Whether OpenVINO kept anything here, besides our own marks. */
function holdsCompiled(dir: string): boolean {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .some(entry => entry.isFile() && path.basename(entry.parentPath) !== 'ready');
}

const lastLine = (text: string): string | undefined =>
  text
    .split(/\r?\n/)
    .filter(line => line.trim().length > 1)
    .at(-1);

const gone = (left?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    if (left?.aborted) resolve();
    left?.addEventListener('abort', () => resolve(), { once: true });
  });

async function healthy(port: number): Promise<boolean> {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/health`);
    await reply.body?.cancel();
    return reply.status === 200;
  } catch {
    return false;
  }
}
