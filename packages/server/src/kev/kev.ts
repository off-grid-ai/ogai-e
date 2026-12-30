// Kev models: a base model, an adapter for it, and a head that points at one of the answers it is given. The engine
// service has no engine for them, so OGAI-E keeps their list and runs them itself, one in memory at a time.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { EngineDevice, LoadedModel, LoadSettings } from '@ogai/router';
import { freePort } from '../lemonade.js';
import type { Progress } from '../packs.js';
import { quietEnv } from '../reports-off.js';
import { shippedFolder } from '../shipped.js';
import type { KevRuntime } from './runtime.js';

export const KEV_RECIPE = 'kev';
export const KEV_CHIPS: readonly EngineDevice[] = ['cuda', 'metal', 'cpu'];

/** A Kev model as the model list has it: `main` is the folder of the checkpoint, `base` the base model's. */
export interface KevModel {
  id: string;
  recipe: typeof KEV_RECIPE;
  labels: string[];
  downloaded: true;
  checkpoints: { main: string; base: string };
}

/** The 9B one joins a 19 GB base to its adapter before it answers. */
const START_WITHIN_MS = 240_000;
const NEEDED = { main: ['head.pt', 'adapter_model.safetensors'], base: ['config.json', 'tokenizer.json'] };

/** Why Kev is not on the chip it was asked to run on. */
export const cantUse = (chip = ''): string => `Kev can't use ${chip} on this computer.`;

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

interface Running {
  model: string;
  /** The chip it was asked to run on. */
  asked: string;
  child: ChildProcess;
  ready: Promise<{ url: string; device: string }>;
  device?: string;
}

export interface KevAnswer {
  chances: number[];
  device: string;
}

export class Kev {
  private readonly models: Map<string, KevModel>;
  private running: Running | undefined;
  /** Starts and stops, one after the other. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly runtime: KevRuntime,
    /** The list of models, kept between starts. */
    private readonly listFile: string,
    private readonly log: (line: string) => void
  ) {
    let saved: KevModel[] = [];
    try {
      saved = JSON.parse(fs.readFileSync(listFile, 'utf8')) as KevModel[];
    } catch {
      // None yet.
    }
    this.models = new Map(saved.map(model => [model.id, model]));
  }

  list(): KevModel[] {
    return [...this.models.values()];
  }

  /** Adds a model from its two folders, or gives one it already has other folders. */
  async add(id: string, checkpoints: unknown, progress?: Progress, signal?: AbortSignal): Promise<void> {
    const { main, base } = (checkpoints ?? {}) as Partial<KevModel['checkpoints']>;
    if (typeof main !== 'string' || typeof base !== 'string')
      throw refuse(400, 'Add a Kev model with its two folders: "main" (the checkpoint) and "base" (the base model).');
    if (!this.runtime.available) throw refuse(501, 'Kev models do not run on this computer.');
    const folders = { main, base };
    for (const [part, files] of Object.entries(NEEDED)) {
      const folder = folders[part as keyof typeof folders];
      const missing = files.find(file => !fs.existsSync(path.join(folder, file)));
      if (missing) throw refuse(400, `${folder} has no ${missing}.`);
    }
    await this.runtime.ready(progress, signal);
    const before = this.models.get(id);
    if (before && (before.checkpoints.main !== main || before.checkpoints.base !== base)) await this.unload(id);
    this.models.set(id, { id, recipe: KEV_RECIPE, labels: ['classification'], downloaded: true, checkpoints: folders });
    fs.mkdirSync(path.dirname(this.listFile), { recursive: true });
    fs.writeFileSync(`${this.listFile}.part`, JSON.stringify(this.list()));
    fs.renameSync(`${this.listFile}.part`, this.listFile);
  }

  /** Puts the model in memory, on `device` or, with none named, on the best chip here. */
  async load(id: string, { device, allow_fallbacks }: LoadSettings = {}): Promise<LoadedModel> {
    const known = KEV_CHIPS.find(chip => chip === device);
    const pinned = device !== undefined && allow_fallbacks !== true;
    if (pinned && !known) throw refuse(422, `Kev does not run on ${device}.`);
    const landed = await this.started(id, known ?? 'auto');
    if (device === undefined || landed.device === device) return this.told(id, landed.device);
    if (pinned) {
      await this.unload(id);
      throw refuse(409, `Pinned to ${device}, but Kev runs on ${landed.device} here.`);
    }
    return this.told(id, landed.device, device);
  }

  loaded(): LoadedModel | undefined {
    const { running } = this;
    return running?.device ? this.told(running.model, running.device) : undefined;
  }

  private told(model: string, device: string, instead?: string): LoadedModel {
    const passed = { runtime: KEV_RECIPE, device: instead as EngineDevice, reason: cantUse(instead) };
    return { model, runtime: KEV_RECIPE, device, fallback_from: instead ? [passed] : [], keep_loaded: true };
  }

  /** How likely each answer is. */
  async decide(
    id: string,
    { text, question, labels }: { text: string; question: string; labels: string[] },
    chip: string,
    signal: AbortSignal
  ): Promise<KevAnswer> {
    const { url, device } = await this.started(id, chip);
    const reply = await fetch(`${url}/v1/systemone`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'kev-latest',
        state: { context: text },
        questions: {
          decision: {
            type: 'choice',
            instructions: question,
            criteria: Object.fromEntries(labels.map((label, index) => [`option_${index}`, label]))
          }
        }
      }),
      signal
    });
    const said = await reply.text();
    if (!reply.ok) throw refuse(502, `Kev answered ${reply.status}: ${said.slice(0, 300)}`);
    const { answers } = JSON.parse(said) as { answers?: { decision?: { probabilities?: Record<string, number> } } };
    const chances = labels.map((_, index) => answers?.decision?.probabilities?.[`option_${index}`]);
    if (!chances.every((chance): chance is number => typeof chance === 'number' && chance >= 0))
      throw refuse(502, 'Kev did not say how likely each answer is.');
    return { chances, device };
  }

  /** Frees this model, or whichever is in memory. */
  unload(id?: string): Promise<void> {
    return this.next(() => this.end(id));
  }

  private next<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(work, work);
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  private async started(id: string, chip: string): Promise<{ url: string; device: string }> {
    const running = await this.next(async () => {
      const now = this.running;
      if (
        now?.model === id &&
        now.child.exitCode === null &&
        (chip === 'auto' || now.asked === chip || now.device === chip)
      )
        return now;
      await this.end();
      return this.start(id, chip);
    });
    return running.ready;
  }

  private async start(id: string, chip: string): Promise<Running> {
    const model = this.models.get(id);
    if (!model) throw refuse(404, `No model called ${id}.`);
    const python = await this.runtime.ready();
    const port = await freePort();
    const { main, base } = model.checkpoints;
    const child = spawn(
      python,
      [
        path.join(shippedFolder('kev', path.dirname(this.listFile)), 'kev-server.py'),
        '--run',
        main,
        '--base',
        base,
        '--port',
        String(port),
        '--device',
        chip
      ],
      {
        cwd: main,
        env: {
          ...quietEnv(),
          KEV_BACKEND: process.platform === 'darwin' ? 'auto' : 'torch',
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          PYTHONUNBUFFERED: '1',
          PYTHONDONTWRITEBYTECODE: '1'
        },
        // It ends when its input closes, so it never outlives this server.
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      }
    );
    child.stdin.on('error', () => undefined);
    const running: Running = { model: id, asked: chip, child, ready: this.whenReady(child, port, id) };
    running.ready.then(
      ({ device }) => (running.device = device),
      () => child.kill('SIGKILL')
    );
    child.once('close', () => {
      if (this.running === running) this.running = undefined;
    });
    this.running = running;
    return running;
  }

  private async whenReady(child: ChildProcess, port: number, id: string): Promise<{ url: string; device: string }> {
    let said = '';
    let failed: string | undefined;
    let crashed = false;
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (chunk: Buffer) => {
        said = `${said}${String(chunk)}`.slice(-16_384);
      });
    child.once('error', error => (failed = error.message));
    child.once('close', (code, signal) => {
      // Windows has no signals: a crash there is an exit code from 0xC0000000 up.
      crashed =
        ['SIGSEGV', 'SIGBUS', 'SIGABRT', 'SIGILL', 'SIGFPE'].includes(signal ?? '') || (code ?? 0) >= 0xc0000000;
      failed ??= crashed
        ? 'it crashed while loading, and its files may be damaged'
        : signal
          ? 'the system stopped it'
          : `it stopped (exit ${code})`;
    });
    const url = `http://127.0.0.1:${port}`;
    const until = Date.now() + START_WITHIN_MS;
    for (;;) {
      const answers = await fetch(`${url}/v1/models`).then(
        reply => reply.ok,
        () => false
      );
      const device = /"kev":\s*\{"device":\s*"(\w+)"/.exec(said)?.[1];
      if (answers && device) {
        this.log(`[kev] ${id} is on ${device}`);
        return { url, device };
      }
      if (failed || Date.now() > until) {
        const lines = said.trim().split('\n').slice(-3).join(' ').slice(-400);
        const memory = /out of memory|cannot allocate|metal.*alloc|cuda.*memory/i.test(said);
        // What Python prints as it crashes is a list of memory addresses: that is for the log.
        if (crashed) this.log(`[kev] ${id} crashed: ${lines}`);
        const why = `${id} did not start: ${failed ?? 'it took too long'}.`;
        const message = crashed ? why : `${why} ${lines}`;
        const type = 'model_load_error';
        const error = { message, type, code: type, ...(memory ? { cause: 'out_of_memory' } : {}) };
        throw Object.assign(new Error(message), { status: 502, body: { error } });
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  private async end(id?: string): Promise<void> {
    const { running } = this;
    if (!running || (id !== undefined && running.model !== id)) return;
    this.running = undefined;
    const { child } = running;
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    const gone = new Promise(resolve => child.once('close', resolve));
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 1_000);
    await gone;
    clearTimeout(force);
  }
}
