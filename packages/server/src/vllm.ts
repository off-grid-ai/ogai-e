// vLLM in OGAI-E: many requests at once on one NVIDIA or AMD GPU (continuous batching, paged KV cache).
// We install it ourselves into a managed Python (uv, Python 3.12) under the OGAI-E home, start `vllm serve` for the
// model a request asks for, and pass the request through. Nothing falls back silently: when vLLM cannot install,
// start or answer, the reason goes into the reply's `ran_on.fallback_from` and the next engine in the plan runs it.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { vllmEngines, type EngineType, type VllmFacts } from '@ogai/router';
import { checkpointBytes, noRoom } from './disk-room.js';

const run = promisify(execFile);

/** vLLM's OpenAI-compatible route for each type it serves. */
export const VLLM_ROUTES: Partial<Record<EngineType, string>> = {
  chat: '/v1/chat/completions',
  embed: '/v1/embeddings',
  rerank: '/v1/rerank'
};

export interface VllmOptions {
  /** OGAI-E's home: the venv goes in <home>/vllm/venv, weights in <home>/hf. */
  home: string;
  /** Share of GPU memory vLLM may take (weights + KV cache). Default 0.85, leaving room for the other engines. */
  gpuMemory?: number;
  /** Longest context a request may use. Default: the model's own. */
  maxModelLen?: number;
  /** Requests vLLM batches together at most. Default: vLLM's own. */
  maxNumSeqs?: number;
  /** Install vLLM on first use when it is missing. Default true. */
  install?: boolean;
  log?: (line: string) => void;
}

const exists = (file: string): boolean => fs.existsSync(file);
const tail = (text: string, lines = 12): string => text.trim().split('\n').slice(-lines).join('\n');

/** Running under WSL 2: vLLM runs there as on Linux, on the Windows driver's CUDA. */
export function isWsl(): boolean {
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

async function answers(cmd: string, args: string[]): Promise<boolean> {
  try {
    await run(cmd, args, { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

/** The process that runs vLLM: our venv's, and where its Python and Hugging Face tools live. */
export class VllmInstall {
  readonly root: string;
  readonly venv: string;
  readonly hfHome: string;
  /** vLLM, Triton and torch compile caches: under the home too, never ~/.cache or /tmp. */
  readonly cache: string;
  constructor(home: string) {
    this.root = path.join(home, 'vllm');
    this.venv = path.join(this.root, 'venv');
    this.hfHome = path.join(home, 'hf');
    this.cache = path.join(this.root, 'cache');
  }
  get python(): string {
    return path.join(this.venv, 'bin', 'python');
  }
  get bin(): string {
    return path.join(this.venv, 'bin', 'vllm');
  }
  get hf(): string {
    return path.join(this.venv, 'bin', 'hf');
  }
  installed(): boolean {
    return exists(this.bin);
  }
}

/** What this machine offers vLLM, for the router: Linux or WSL 2, an NVIDIA or AMD GPU, and vLLM itself. */
export async function probeVllm(install: VllmInstall): Promise<VllmFacts> {
  const platform = process.platform;
  if (platform !== 'linux') return { platform, nvidia: false, rocm: false, installed: false };
  const [nvidia, rocm] = await Promise.all([
    answers('nvidia-smi', ['-L']),
    exists('/dev/kfd') ? answers('rocminfo', []) : Promise.resolve(false)
  ]);
  const installed = install.installed();
  return {
    platform,
    wsl: isWsl(),
    nvidia,
    rocm,
    installed,
    ...(installed ? {} : { reason: `vLLM is not installed yet; OGAI-E installs it into ${install.venv} on first use.` })
  };
}

/** uv on PATH, in ~/.local/bin, or installed there with the user's pip. */
async function findUv(log: (line: string) => void): Promise<string> {
  const home = process.env.HOME ?? '';
  for (const candidate of ['uv', path.join(home, '.local', 'bin', 'uv')]) {
    if (await answers(candidate, ['--version'])) return candidate;
  }
  log('Installing uv (the Python installer vLLM is set up with) for this user...');
  await run('python3', ['-m', 'pip', 'install', '--user', '--break-system-packages', 'uv'], { timeout: 600_000 });
  const uv = path.join(home, '.local', 'bin', 'uv');
  if (!(await answers(uv, ['--version'])))
    throw new Error('Could not install uv: install it from https://docs.astral.sh/uv/ and start OGAI-E again.');
  return uv;
}

/** Run a setup command, keeping its output for the error when it fails. */
function step(cmd: string, args: string[], env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (chunk: Buffer): void => {
      out = (out + chunk.toString()).slice(-20_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} ${args.slice(0, 3).join(' ')} failed:\n${tail(out)}`));
    });
    log(`  ${path.basename(cmd)} ${args.join(' ')}`);
  });
}

/** Disk a fresh vLLM install takes: 20 GB measured for vLLM 0.36 on a clean home (venv with torch and its CUDA
 *  libraries, FlashInfer's prebuilt kernels, and uv's cache, which it hardlinks from on the same disk). */
export const VLLM_INSTALL_BYTES = 20 * 1024 ** 3;

/** Install vLLM into our own Python 3.12 venv (vLLM's wheels carry their CUDA libraries; only the driver is needed). */
export async function installVllm(install: VllmInstall, log: (line: string) => void): Promise<void> {
  const env = { ...process.env, UV_CACHE_DIR: path.join(install.root, 'uv-cache') };
  if (!install.installed()) {
    const why = noRoom(
      'vLLM',
      VLLM_INSTALL_BYTES,
      install.root,
      'Start ogai-e with --home on a bigger disk, or set OGAI_E_HOME.'
    );
    if (why) throw new Error(why);
    fs.mkdirSync(install.root, { recursive: true });
    const uv = await findUv(log);
    log(`Installing vLLM into ${install.venv} (a few GB, once)...`);
    if (!exists(install.python)) await step(uv, ['venv', '--python', '3.12', install.venv], env, log);
    await step(uv, ['pip', 'install', '--python', install.python, 'vllm'], env, log);
    if (!install.installed()) throw new Error(`vLLM did not install into ${install.venv}.`);
  }
  await installKernels(install, env, log);
}

/** FlashInfer's prebuilt kernels, once per install (installs made before this step get them on their next start).
 *  Without them an FP4 (NVFP4) model fails to start on a machine with no CUDA toolkit. Other models still run if
 *  this fails, so a failure is logged, not thrown. */
async function installKernels(
  install: VllmInstall,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void
): Promise<void> {
  const done = path.join(install.root, 'kernels.ok');
  if (exists(done)) return;
  const uv = await findUv(log);
  const PATH = [path.dirname(install.bin), path.dirname(uv), process.env.PATH].join(path.delimiter);
  try {
    await step(install.bin, ['download-kernels'], { ...env, PATH }, log);
    fs.writeFileSync(done, `${new Date().toISOString()}\n`);
  } catch (error) {
    log(`vLLM's prebuilt kernels did not install, so FP4 models may not start: ${(error as Error).message}`);
  }
}

/** Files a vLLM pull leaves out, as its hf download --exclude patterns do. */
function vllmSkips(file: string): boolean {
  return file.endsWith('.gguf') || file.endsWith('.pth') || file.startsWith('original/');
}

/** A free local port for vLLM to listen on. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** The `vllm serve` arguments for a model and the type it serves. */
export function serveArgs(
  model: string,
  type: EngineType,
  port: number,
  options: Pick<VllmOptions, 'gpuMemory' | 'maxModelLen' | 'maxNumSeqs'>
): string[] {
  return [
    'serve',
    model,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--served-model-name',
    model,
    '--gpu-memory-utilization',
    String(options.gpuMemory ?? 0.85),
    ...(options.maxModelLen ? ['--max-model-len', String(options.maxModelLen)] : []),
    ...(options.maxNumSeqs ? ['--max-num-seqs', String(options.maxNumSeqs)] : []),
    // Embeddings and rerank run vLLM's pooling runner; chat (with pictures, for vision models) its generate runner.
    ...(type === 'embed' || type === 'rerank' ? ['--runner', 'pooling'] : [])
  ];
}

interface Serving {
  model: string;
  type: EngineType;
  url: string;
  child: ChildProcess;
  ready: Promise<void>;
  /** Answering on /health: until then the model is still loading. */
  up?: boolean;
}

/**
 * Starts and supervises vLLM: one `vllm serve` at a time (it takes the GPU memory it is given), swapped when a
 * request names another model. Requests for the model being started wait for it; a start that fails says why.
 */
export class VllmProcess {
  readonly install: VllmInstall;
  private serving?: Serving;
  private installing?: Promise<void>;
  /** The install (venv and kernels) has finished, whatever the kernels step said. */
  private installDone = false;
  private readonly pulling = new Map<string, Promise<void>>();
  /** Why vLLM could not install, kept so every later request says so at once instead of trying again. */
  private broken?: string;
  /** vLLM's version, from its own /version once it is serving: `ran_on.build` is vllm-<version>. */
  version?: string;

  constructor(private readonly options: VllmOptions) {
    this.install = new VllmInstall(options.home);
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  private env(): NodeJS.ProcessEnv {
    const cache = this.install.cache;
    return {
      ...process.env,
      HF_HOME: this.install.hfHome,
      VLLM_CACHE_ROOT: path.join(cache, 'vllm'),
      TRITON_CACHE_DIR: path.join(cache, 'triton'),
      TORCHINDUCTOR_CACHE_DIR: path.join(cache, 'torchinductor'),
      XDG_CACHE_HOME: cache,
      VLLM_NO_USAGE_STATS: '1',
      DO_NOT_TRACK: '1'
    };
  }

  async probe(): Promise<VllmFacts> {
    const facts = await probeVllm(this.install);
    // Not installed yet but installable: the router may plan it; the step installs on first use.
    if (!facts.installed && this.options.install !== false && !this.broken && (facts.nvidia || facts.rocm)) {
      return { ...facts, installed: true };
    }
    return this.broken ? { ...facts, installed: false, reason: this.broken } : facts;
  }

  /** The router's view: vLLM's capability here, or why it has none. */
  async engines(): Promise<ReturnType<typeof vllmEngines>> {
    return vllmEngines(await this.probe());
  }

  /** Download a Hugging Face model (safetensors, AWQ, GPTQ, FP8) so vLLM starts from disk. */
  pull(model: string): Promise<void> {
    const running = this.pulling.get(model);
    if (running) return running;
    const job = (async () => {
      // The model's real size (and the venv's, if vLLM still has to install) against the home's free space.
      const bytes = await checkpointBytes(model, vllmSkips);
      const total = bytes === undefined ? undefined : bytes + (this.install.installed() ? 0 : VLLM_INSTALL_BYTES);
      const why = noRoom(
        this.install.installed() ? model : `${model} with vLLM`,
        total,
        this.install.root,
        'Start ogai-e with --home on a bigger disk, or set OGAI_E_HOME.'
      );
      if (why) throw Object.assign(new Error(`Not pulling it: ${why}`), { status: 507 });
      await this.ensureInstalled();
      this.log(`Pulling ${model} from Hugging Face for vLLM...`);
      await step(
        this.install.hf,
        ['download', model, '--exclude', '*.gguf', '--exclude', '*.pth', '--exclude', 'original/*'],
        this.env(),
        this.log.bind(this)
      );
      this.log(`Pulled ${model}`);
    })().finally(() => this.pulling.delete(model));
    this.pulling.set(model, job);
    return job;
  }

  private ensureInstalled(): Promise<void> {
    if (this.broken) return Promise.reject(new Error(this.broken));
    if (this.options.install === false && !this.install.installed()) {
      return Promise.reject(new Error(`vLLM is not installed in ${this.install.venv}, and installing it is off.`));
    }
    this.installing ??= installVllm(this.install, this.log.bind(this)).then(
      () => {
        this.installDone = true;
      },
      (error: Error) => {
        this.broken = `vLLM could not be installed: ${error.message}`;
        this.installing = undefined;
        throw new Error(this.broken);
      }
    );
    return this.installing;
  }

  /** vLLM serving `model` for `type`: started (or swapped in) when needed. Rejects with why it could not start. */
  async ready(model: string, type: EngineType): Promise<string> {
    const current = this.serving;
    if (
      current &&
      current.model === model &&
      (current.type === type || (current.type === 'chat') === (type === 'chat'))
    ) {
      await current.ready;
      return current.url;
    }
    await this.ensureInstalled();
    if (current) await this.stop();
    await this.pull(model);
    const port = await freePort();
    const args = serveArgs(model, type, port, this.options);
    this.log(`Starting vLLM: vllm ${args.join(' ')}`);
    const child = spawn(this.install.bin, args, { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    const url = `http://127.0.0.1:${port}`;
    let out = '';
    const keep = (chunk: Buffer): void => {
      out = (out + chunk.toString()).slice(-40_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const ready = new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = (error?: Error): void => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (error) reject(error);
        else resolve();
      };
      child.once('exit', code => finish(new Error(`vLLM stopped before it was ready (exit ${code}):\n${tail(out)}`)));
      child.once('error', error => finish(new Error(`vLLM did not start: ${error.message}`)));
      const timer = setInterval(() => {
        fetch(`${url}/health`).then(
          res => res.ok && finish(),
          () => undefined
        );
      }, 1000);
    });
    const serving: Serving = { model, type, url, child, ready };
    this.serving = serving;
    try {
      await ready;
      serving.up = true;
    } catch (error) {
      if (this.serving === serving) this.serving = undefined;
      child.kill('SIGTERM');
      throw error;
    }
    child.once('exit', code => {
      if (this.serving === serving) {
        this.log(`[vllm] ${model} stopped (exit ${code}): ${tail(out, 4)}`);
        this.serving = undefined;
      }
    });
    this.version ??= await fetch(`${url}/version`).then(
      async r => ((await r.json()) as { version?: string }).version,
      () => undefined
    );
    this.log(`vLLM ${this.version ?? ''} is serving ${model} on ${url}`);
    return url;
  }

  /**
   * What vLLM still has to do before it can answer `model`, said for a person, or undefined when it is answering it
   * now. A request that may move goes to the next engine meanwhile and names this as the reason.
   */
  setup(model: string): string | undefined {
    const serving = this.serving;
    if (serving?.model === model && serving.up) return undefined;
    const installing = this.installing !== undefined && !this.installDone;
    if (installing && !this.install.installed()) return 'installing vLLM (about 20 GB, once per machine)';
    if (installing && !exists(path.join(this.install.root, 'kernels.ok'))) {
      return "fetching vLLM's prebuilt kernels (about 3 GB, once per machine)";
    }
    if (this.pulling.has(model)) return `downloading ${model} (once)`;
    if (serving?.model === model) return `loading ${model} onto the GPU`;
    return `starting ${model}`;
  }

  /** The model vLLM is serving now, if any. */
  get current(): { model: string; type: EngineType } | undefined {
    return this.serving && { model: this.serving.model, type: this.serving.type };
  }

  async stop(): Promise<void> {
    const serving = this.serving;
    this.serving = undefined;
    if (!serving || serving.child.exitCode !== null) return;
    const exited = new Promise(resolve => serving.child.once('exit', resolve));
    serving.child.kill('SIGTERM');
    const force = setTimeout(() => serving.child.kill('SIGKILL'), 20_000);
    await exited;
    clearTimeout(force);
  }
}
