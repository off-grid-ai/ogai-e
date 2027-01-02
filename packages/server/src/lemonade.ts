import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadFailure } from '@ogai/router';
import { cardFor, cardsIn, isDeviceList, type CardWork, type ListedDevice } from './devices.js';
import { nvidiaMemory, type CardMemory } from './machine.js';
import { ask, lemonadeInfo, localHost, type LemonadeHost } from './lemonade-run.js';
import { withProcessor, type OneProgramRecipe } from './metal-processor.js';
import { quietEnv } from './reports-off.js';
import { INTEL_NPU, npuEnv } from './npu.js';
import { ONNX_RECIPE, onnxConfig } from './onnx.js';
import { PAGE_READER, PAGE_READER_FILE } from './pages/reader.js';
import { shippedFolder } from './shipped.js';
import { SOUND_LABEL, SOUND_MODEL, SOUND_MODEL_FILE, SOUND_MODEL_FOLDER } from './sound/features.js';
import { speechThreads, whisperFlags } from './speech/whisper.js';

const run = promisify(execFile);

/** engine.json inside a pack: the chip its engines were built for and the models that ship with them. */
export interface EngineFolder {
  dir: string;
  backend: string;
  models: { id: string; kind: string; files: string[] }[];
  /** Engines kept somewhere else, used in place of the folder's own. */
  programs?: EnginePrograms;
}

/** A core engine's program for a chip: `{ llama: { cuda: '/packs/nvidia/llama-cuda/llama-server' } }`. */
export type EnginePrograms = Partial<Record<'llama' | 'sd' | 'whisper', Record<string, string>>>;

/** Where a model goes when nobody names a chip: the fastest this machine has, then the next. */
export const CHIPS_BEST_FIRST = ['cuda', 'metal', 'vulkan', 'cpu'];

export function readEngineFolder(dir: string, programs?: EnginePrograms): EngineFolder {
  // A folder that carries only some engines (a Mac's MLX) names its chip apart.
  const {
    chip,
    backend = chip,
    models = []
  } = JSON.parse(fs.readFileSync(path.join(dir, 'engine.json'), 'utf8')) as {
    chip?: unknown;
    backend?: unknown;
    models?: EngineFolder['models'];
  };
  if (typeof backend !== 'string') throw new Error(`${dir}/engine.json names no backend.`);
  return { dir, backend, models, programs };
}

const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);

/** Engines a pack may carry beside the core three, by Lemonade recipe, and the chips each can be started on. */
const EXTRA_ENGINES: Record<string, { program: string; backends: readonly string[] }> = {
  onnxruntime: { program: 'ort-server', backends: ['cpu'] },
  executorch: { program: 'executorch-speech', backends: ['cpu'] },
  anemll: { program: 'anemll-server', backends: ['ane'] },
  litert: { program: 'litert-server', backends: ['gpu', 'cpu'] },
  // Kokoros built with ONNX Runtime's CUDA provider: the voice on an NVIDIA card. On an RTX PRO 6000 Max-Q it speaks
  // 81 s of audio in 0.70 s (117x real time), against 2.2 s through llama.cpp (36x), with the same Whisper word check.
  kokoro: { program: 'koko', backends: ['cuda'] }
};

/** LiteRT-LM's models (.litertlm). Their engine names its chips only "gpu" and "cpu". */
export const LITERT_RECIPE = 'litert';

/** The order to try a recipe's chips in, best first. */
export const chipOrder = (recipe: string): readonly string[] => EXTRA_ENGINES[recipe]?.backends ?? CHIPS_BEST_FIRST;

/** The voice as ONNX for Kokoros, when the pack carries it: models/kokoro-onnx/index.json names model and voices. */
export const KOKORO_ONNX_INDEX = path.join('kokoro-onnx', 'index.json');

/** The first macOS each of these starts on, as its Darwin number (macOS 14 is 23, 15 is 24). macOS refuses to start a
 *  program built for a newer one, so on an older Mac the engine is not offered. */
const FIRST_DARWIN: Record<string, number> = { onnxruntime: 23, mlx: 24, executorch: 24, anemll: 24 };

export const startsOnThisSystem = (
  recipe: string,
  platform: string = process.platform,
  release: string = os.release()
): boolean => platform !== 'darwin' || Number.parseInt(release, 10) >= (FIRST_DARWIN[recipe] ?? 0);

/** The pack's extra engines that are present and start on this system, each with its program. */
export function extraEngines(folder: EngineFolder): Record<string, string> {
  return Object.fromEntries(
    Object.entries(EXTRA_ENGINES)
      .map(([recipe, { program }]) => [recipe, path.join(folder.dir, 'bin', program, exe(program))] as const)
      .filter(([recipe, program]) => startsOnThisSystem(recipe) && fs.existsSync(program))
  );
}

/** One of the core engines, for a chip: the CUDA pack names its folders llama-cuda and llama-cpu, the others llama. */
export function engineBin(folder: EngineFolder, name: keyof EnginePrograms, chip: string): string {
  const elsewhere = folder.programs?.[name]?.[chip];
  if (elsewhere) return elsewhere;
  // The Intel NPU's build is named after what it runs on, OpenVINO.
  const suffix = chip === INTEL_NPU ? '-openvino' : chip === 'cuda' || chip === 'cpu' ? `-${chip}` : '';
  return path.join(folder.dir, 'bin', name + suffix, exe(`${name}-server`));
}

/** llama.cpp for the Intel NPU, when these engines have it. It is kept out of `chipsFor`: it runs only when named. */
export function npuProgram(folder: EngineFolder): string | undefined {
  const program = engineBin(folder, 'llama', INTEL_NPU);
  return fs.existsSync(program) ? program : undefined;
}

/** The chips there is a program of this engine for, best first. The folder with no suffix is Vulkan in a CUDA pack, and
 *  the pack's own chip in any other. */
export function chipsFor(folder: EngineFolder, name: keyof EnginePrograms): string[] {
  const own = folder.backend === 'cuda' ? ['cuda', 'vulkan', 'cpu'] : [folder.backend, 'cpu'];
  const chips = new Set([...own, ...Object.keys(folder.programs?.[name] ?? {})]);
  return [...chips]
    .filter(chip => chip !== INTEL_NPU)
    .filter(chip => fs.existsSync(engineBin(folder, name, chip)))
    .sort((a, b) => CHIPS_BEST_FIRST.indexOf(a) - CHIPS_BEST_FIRST.indexOf(b));
}

/** The engines whose Metal program is also the one for the processor: there is no other for it in these engines. */
function oneProgramFor(folder: EngineFolder): OneProgramRecipe[] {
  if (folder.backend !== 'metal') return [];
  const engines = { llamacpp: 'llama', whispercpp: 'whisper' } as const;
  return (Object.keys(engines) as OneProgramRecipe[]).filter(name => !chipsFor(folder, engines[name]).includes('cpu'));
}

/** Take off the mark macOS puts on files from a download, which stops an engine from starting. */
async function clearQuarantine(folder: EngineFolder): Promise<void> {
  if (process.platform !== 'darwin') return;
  const programs = Object.values(folder.programs ?? {}).flatMap(byChip => Object.values(byChip));
  const dirs = new Set([folder.dir, ...programs.map(program => path.dirname(program))]);
  // Fails on a folder this user may not change, such as one inside a signed app, which has no such mark.
  await Promise.all([...dirs].map(dir => run('/usr/bin/xattr', ['-cr', dir]).catch(() => undefined)));
}

/** Library folders the engines look in: each engine's own folder, the CUDA runtime, and lemond's own. */
export function engineEnv(folder: EngineFolder, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const bin = path.join(folder.dir, 'bin');
  const dirs = fs.existsSync(bin)
    ? fs
        .readdirSync(bin)
        .map(name => path.join(bin, name))
        .filter(dir => fs.statSync(dir).isDirectory())
    : [];
  const elsewhere = Object.values(folder.programs ?? {})
    .flatMap(byChip => Object.values(byChip))
    .map(program => path.dirname(program));
  // A CUDA engine kept elsewhere has its NVIDIA libraries in the folder beside it.
  const nvidia = ['cuda-runtime', 'onnx-cuda'].flatMap(name => elsewhere.map(dir => path.join(dir, '..', name)));
  const libs = [folder.dir, ...dirs, ...elsewhere, ...nvidia];
  // A CUDA engine compiles its programs for the card once; past NVIDIA's own 1 GB it would do so on every start.
  const cache = { CUDA_CACHE_MAXSIZE: '4294967296', __GL_SHADER_DISK_CACHE_SIZE: '4294967296' };
  const quiet = quietEnv(env);
  if (process.platform === 'linux') {
    return {
      ...cache,
      ...quiet,
      LD_LIBRARY_PATH: [...libs, env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter)
    };
  }
  if (process.platform === 'win32') {
    return {
      ...cache,
      ...quiet,
      PATH: [...libs, env.PATH].filter(Boolean).join(path.delimiter),
      GGML_VK_DISABLE_BFLOAT16: env.GGML_VK_DISABLE_BFLOAT16 ?? '1'
    };
  }
  return quiet;
}

/** Chips a computer may not have, or have no driver for. A Mac always has its own. */
const MAY_BE_MISSING = new Set(['cuda', 'vulkan']);

/** The engines that can say which devices they find. */
const ASKED = ['llama', 'sd'] as const;

/** What an engine for this chip says it can run on here. Empty when it can't start. */
async function listDevices(
  folder: EngineFolder,
  chip: string,
  engine: (typeof ASKED)[number] = 'llama'
): Promise<string> {
  try {
    const program = engineBin(folder, engine, chip);
    const env = engineEnv(folder);
    // Its own libraries first, as Lemonade starts it: another chip's build of the same ones finds no device.
    if (process.platform === 'linux') env.LD_LIBRARY_PATH = `${path.dirname(program)}:${env.LD_LIBRARY_PATH}`;
    const { stdout, stderr } = await run(program, ['--list-devices'], {
      timeout: 60_000,
      env,
      windowsHide: true
    });
    return `${stdout}\n${stderr}`;
  } catch {
    return '';
  }
}

/** Whether an engine built for this chip lists a device of its kind here: there is a card, and a driver it can use. */
async function hasDevice(folder: EngineFolder, chip: string): Promise<boolean> {
  if (!MAY_BE_MISSING.has(chip)) return true;
  for (const engine of ASKED)
    if (chipsFor(folder, engine).includes(chip) && cardsIn(await listDevices(folder, chip, engine), chip).length > 0)
      return true;
  return false;
}

/** Ask one engine program, wherever it is kept, for the cards of the chip it was built for. `usable` says whether to
 *  start it for that chip. A picture engine that gives no list keeps its place, because older builds can't list. */
export async function engineCards(
  program: string,
  engine: (typeof ASKED)[number],
  chip: string
): Promise<{ usable: boolean; cards: ListedDevice[] }> {
  const programs = { [engine]: { [chip]: program } };
  const folder: EngineFolder = { dir: path.dirname(program), backend: chip, models: [], programs };
  let list = '';
  for (let tries = 0; tries < 2 && !isDeviceList(list); tries++) list = await listDevices(folder, chip, engine);
  const cards = cardsIn(list, chip);
  return { usable: cards.length > 0 || (engine === 'sd' && !isDeviceList(list)), cards };
}

/** The best chip the pack's engines can use here. The processor when there is no other. */
export async function usableChip(folder: EngineFolder): Promise<string> {
  const built = new Set(ASKED.flatMap(engine => chipsFor(folder, engine)));
  for (const chip of CHIPS_BEST_FIRST) if (built.has(chip) && (await hasDevice(folder, chip))) return chip;
  return MAY_BE_MISSING.has(folder.backend) ? 'cpu' : folder.backend;
}

/** Lemonade's settings: our engines only, nothing fetched but models, no telemetry, locked with a key. */
export function lemonadeConfig(
  folder: EngineFolder,
  chip: string,
  port: number,
  maxLoaded: number,
  /** Chips the engines looked for and did not find: no model is tried on them. */
  absent: readonly string[] = [],
  socketPort = port + 1
): Record<string, unknown> {
  const engine = (name: keyof EnginePrograms): Record<string, unknown> => {
    const built = chipsFor(folder, name);
    const present = built.filter(other => !absent.includes(other));
    const chips = present.length ? present : built;
    // An engine with no program for this chip runs on the best one it has.
    const backend = chips.includes(chip) ? chip : (chips[0] ?? chip);
    const bin = engineBin(folder, name, backend);
    return {
      backend,
      cpu_bin: bin,
      // Every chip it can use, so a model that doesn't fit on the best one can move to the next.
      ...Object.fromEntries(chips.map(other => [`${other}_bin`, engineBin(folder, name, other)])),
      [`${backend}_bin`]: bin
    };
  };
  // An engine looked for any graphics card and found none, so the small models' ways to one lead nowhere either. To try
  // one costs every model in memory: the service empties it when a load fails.
  const noCard = absent.includes('vulkan') && ASKED.some(name => chipsFor(folder, name).includes('vulkan'));
  return {
    config_version: 2,
    host: '127.0.0.1',
    port,
    websocket_port: socketPort,
    broadcast: false,
    telemetry: false,
    // Models are pulled on request; programs never are: they come from the checked pack.
    offline: false,
    no_fetch_executables: true,
    auto_check_model_updates: false,
    auto_update_models: false,
    max_loaded_models: maxLoaded,
    llamacpp: {
      ...engine('llama'),
      prefer_system: false,
      ...(npuProgram(folder) ? { [`${INTEL_NPU}_bin`]: npuProgram(folder) } : {})
    },
    sdcpp: engine('sd'),
    // The Mac speech program is one build for the graphics chip and the Neural Engine: a request says which.
    whispercpp: {
      ...engine('whisper'),
      args: whisperFlags(speechThreads(os.availableParallelism())),
      ...(chip === 'metal' ? { ane_bin: engineBin(folder, 'whisper', chip) } : {})
    },
    ...Object.fromEntries(
      Object.entries(extraEngines(folder)).map(([recipe, program]) => [
        recipe,
        recipe === ONNX_RECIPE
          ? onnxConfig(
              program,
              noCard ? [...absent, 'directml', 'webgpu'] : absent,
              (engineEnv(folder).PATH ?? '').split(path.delimiter).filter(Boolean)
            )
          : Object.fromEntries(
              (EXTRA_ENGINES[recipe]?.backends ?? ['cpu'])
                // With no card, Windows offers LiteRT one made of software, which is slower than the processor.
                .filter(backend => !(noCard && backend === 'gpu'))
                .map(backend => [`${backend}_bin`, program])
            )
      ])
    )
  };
}

const isProjector = (name: string): boolean => /mmproj/i.test(name);

/** The models that ship with us (search, re-ranking, a voice), in Lemonade's own model list. `home` is for files. */
export function bundledModels(folder: EngineFolder, home: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const { [ONNX_RECIPE]: onnx } = extraEngines(folder);
  const reader = onnx && path.join(path.dirname(onnx), PAGE_READER_FILE);
  if (reader && fs.existsSync(reader))
    out[PAGE_READER] = { checkpoint: reader, labels: ['custom', 'ocr'], recipe: ONNX_RECIPE, source: 'local_path' };
  if (onnx)
    out[SOUND_MODEL] = {
      checkpoint: path.join(shippedFolder(SOUND_MODEL_FOLDER, home), SOUND_MODEL_FILE),
      labels: ['custom', 'embeddings', SOUND_LABEL],
      recipe: ONNX_RECIPE,
      source: 'local_path'
    };
  const kokoroOnnx =
    'kokoro' in extraEngines(folder) && fs.existsSync(path.join(folder.dir, 'models', KOKORO_ONNX_INDEX));
  for (const { id, kind, files } of folder.models) {
    const at = (name: string): string => path.join(folder.dir, 'models', name);
    const projector = files.find(isProjector);
    const main = files.find(name => !isProjector(name));
    if (!main) continue;
    const entry = (recipe: string, labels: string[], weights: object): void => {
      out[id] = { ...weights, labels: ['custom', ...labels], recipe, source: 'local_path' };
    };
    if (kind === 'embedding') entry('llamacpp', ['embeddings'], { checkpoint: at(main) });
    else if (kind === 'reranking') entry('llamacpp', ['reranking'], { checkpoint: at(main) });
    else if (kind === 'voice' && kokoroOnnx)
      // The same Kokoro 82M, on the faster engine the pack carries for it.
      entry('kokoro', ['tts'], { checkpoint: at(KOKORO_ONNX_INDEX) });
    else if (kind === 'voice' && projector)
      entry('llamacpp', ['tts'], { checkpoints: { main: at(main), mmproj: at(projector) } });
    else if (kind === 'text' || kind === 'vision') {
      entry(
        'llamacpp',
        projector ? ['vision'] : [],
        projector ? { checkpoints: { main: at(main), mmproj: at(projector) } } : { checkpoint: at(main) }
      );
    }
  }
  return out;
}

/** Free ports on the loopback address, all different: each is held until every one is found. */
async function freePorts(count: number): Promise<number[]> {
  const probes = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<net.Server>((resolve, reject) => {
          const probe = net.createServer();
          probe.once('error', reject);
          // Port 0: the system hands every caller a different one, so two copies starting together don't clash.
          probe.listen(0, '127.0.0.1', () => resolve(probe));
        })
    )
  );
  const ports = probes.map(probe => (probe.address() as net.AddressInfo).port);
  await Promise.all(probes.map(probe => new Promise(resolve => probe.close(resolve))));
  return ports;
}

/** A free port on the loopback address. */
export const freePort = async (): Promise<number> => (await freePorts(1))[0];

export interface LemonadeOptions {
  /** Settings, model cache and log. */
  workDir: string;
  /** Models Lemonade keeps loaded at once, per kind. */
  maxLoaded?: number;
  /** Force a chip (cuda, vulkan, metal, cpu) instead of probing. */
  chip?: string;
  log?: (line: string) => void;
}

/** What was written to a file after `from`, at most its last 256 KB. */
function readFrom(file: string, from: number): string {
  try {
    const bytes = fs.readFileSync(file).subarray(from);
    return bytes.subarray(Math.max(0, bytes.length - 256 * 1024)).toString('utf8');
  } catch {
    return '';
  }
}

/** Where what the Intel NPU compiled is kept. */
export const npuCache = (workDir: string): string => path.join(workDir, 'cache', 'openvino');

/** lemond stops itself and its engines when this pipe closes, which is what happens when this process dies. */
const WATCHES_PARENT = process.platform !== 'win32';

/** lemond stops its engines on SIGTERM. Windows has no such signal: it ends lemond alone and leaves its engines running,
 *  so there lemond and everything it started end together. */
async function askToStop(child: ChildProcess): Promise<void> {
  if (process.platform === 'win32') {
    // The system's own, never one found on PATH.
    const taskkill = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const ended = await run(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).then(
      () => true,
      () => false
    );
    if (ended) return;
  }
  child.kill('SIGTERM');
}

/** The engines that are set to one chip, and the part of Lemonade's settings each is set in. */
const CORE_SECTIONS = { llamacpp: 'llamacpp', 'sd-cpp': 'sdcpp', whispercpp: 'whispercpp' } as const;

/** Another program can take the port between picking it and using it. */
const START_TRIES = 3;
const READY_TRIES = 300;
const READY_WAIT_MS = 200;
/** lemond looks for the signal twice a second. */
const RESCAN_WITHIN_MS = 10_000;

/** What lemond says when another program took one of its ports first: its own server, then its web socket's. */
const PORT_TAKEN = /failed to bind|socket_bind: ERROR/i;

/** lemond, started from the pack as this server's child and locked with a key only the server holds. */
export class LemonadeProcess {
  private child: ChildProcess | null = null;
  host: LemonadeHost | null = null;
  chip = '';

  constructor(
    private readonly folder: EngineFolder,
    private readonly options: LemonadeOptions
  ) {}

  get running(): boolean {
    // A process the system killed has a signal and no exit code.
    return this.host !== null && this.child?.exitCode === null && this.child.signalCode === null;
  }

  async start(): Promise<LemonadeHost> {
    for (let tries = 1; ; tries++) {
      try {
        return await this.startOnce();
      } catch (error) {
        if (tries === START_TRIES || !PORT_TAKEN.test((error as Error).message)) throw error;
      }
    }
  }

  private async startOnce(): Promise<LemonadeHost> {
    const { folder, options } = this;
    const log = options.log ?? (() => {});
    await clearQuarantine(folder);
    this.chip = options.chip ?? (await usableChip(folder));
    // The search goes best first, so every chip before the one it found is not here.
    const absent = options.chip ? [] : CHIPS_BEST_FIRST.slice(0, Math.max(0, CHIPS_BEST_FIRST.indexOf(this.chip)));
    const [port, socketPort] = (await freePorts(2)) as [number, number];
    const key = randomBytes(24).toString('hex');
    const config = path.join(options.workDir, 'config');
    const cache = path.join(options.workDir, 'cache');
    fs.mkdirSync(config, { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(
      path.join(config, 'config.json'),
      JSON.stringify(lemonadeConfig(folder, this.chip, port, options.maxLoaded ?? 2, absent, socketPort), null, 2)
    );
    // Models pulled earlier stay listed; the pack's own models are written fresh each start.
    const listFile = path.join(config, 'user_models.json');
    let listed: Record<string, unknown>;
    try {
      listed = JSON.parse(fs.readFileSync(listFile, 'utf8')) as Record<string, unknown>;
    } catch {
      listed = {};
    }
    fs.writeFileSync(listFile, JSON.stringify({ ...listed, ...bundledModels(folder, options.workDir) }, null, 2));
    const logFile = path.join(options.workDir, 'lemonade.log');
    const out = fs.openSync(logFile, 'w');
    const child = spawn(
      path.join(folder.dir, exe('lemond')),
      [
        ...['--port', String(port), '--host', '127.0.0.1', '--no-broadcast'],
        ...(WATCHES_PARENT ? ['--watchdog-fd', '3'] : []),
        cache,
        config
      ],
      {
        cwd: folder.dir,
        env: { ...engineEnv(folder), ...npuEnv(npuCache(options.workDir)), LEMONADE_API_KEY: key, LLAMA_API_KEY: key },
        stdio: ['ignore', out, out, ...(WATCHES_PARENT ? (['pipe'] as const) : [])],
        windowsHide: true
      }
    );
    fs.closeSync(out);
    let failed: Error | null = null;
    child.once('error', error => (failed = error));
    this.child = child;
    const host = withProcessor(localHost(`http://127.0.0.1:${port}`, key), oneProgramFor(folder));
    for (let i = 0; i < READY_TRIES && !failed && child.exitCode === null; i++) {
      if (await this.healthy(host)) {
        this.host = host;
        host.watchLog = () => {
          const from = fs.statSync(logFile, { throwIfNoEntry: false })?.size ?? 0;
          return () => readFrom(logFile, from);
        };
        await this.leaveRefusedChips(host, log);
        log(`Lemonade is up on ${this.chip} (log: ${logFile})`);
        return host;
      }
      await new Promise(resolve => setTimeout(resolve, READY_WAIT_MS));
    }
    await this.stop();
    const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').slice(-15).join('\n') : '';
    const error = new Error(
      `lemond did not start${failed ? ': ' + (failed as Error).message : ''}. Last lines of ${logFile}:\n${tail}`
    );
    const cause = loadFailure(tail);
    throw cause ? Object.assign(error, { code: cause.code, facts: cause.facts }) : error;
  }

  /**
   * lemond has rules of its own for a chip: with an NVIDIA driver older than it asks for, it refuses a card that the
   * engine itself can list. An engine set to a chip lemond refuses runs nowhere, so it is set to the best one lemond takes.
   */
  private async leaveRefusedChips(host: LemonadeHost, log: (line: string) => void): Promise<void> {
    const info = await lemonadeInfo(host);
    for (const [recipe, section] of Object.entries(CORE_SECTIONS)) {
      const backends = info?.recipes?.[recipe]?.backends ?? {};
      const { backend: chosen } = (info?.config?.[section] ?? {}) as { backend?: string };
      if (!chosen || !backends[chosen] || backends[chosen].state === 'installed') continue;
      const next = CHIPS_BEST_FIRST.find(chip => backends[chip]?.state === 'installed');
      if (!next) continue;
      const res = await ask(host, '/internal/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [section]: { backend: next } })
      });
      const why = backends[chosen].message ?? backends[chosen].state;
      if (!res.ok) throw new Error(`Lemonade refuses ${chosen} (${why}) and would not move ${recipe} to ${next}.`);
      log(`${recipe} runs on ${next}, because Lemonade refuses ${chosen}: ${why}`);
      if (recipe === 'llamacpp') this.chip = next;
    }
  }

  /** The memory now of the graphics card this work goes on, or undefined when nothing says. Its engine is asked first: it
   *  may list two NVIDIA cards in another order than nvidia-smi. */
  async cardMemory(chip: string, work: CardWork): Promise<CardMemory | undefined> {
    const listed = cardFor(work, cardsIn(await listDevices(this.folder, chip), chip));
    return listed ?? (chip === 'cuda' ? ((await nvidiaMemory(work)) ?? undefined) : undefined);
  }

  private async healthy(host: LemonadeHost): Promise<boolean> {
    try {
      const res = await fetch(`${host.url}/api/v1/health`, { headers: { authorization: `Bearer ${host.key}` } });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Have lemond look again at which engines are installed. It looks once and keeps the answer, so an engine added
   * beside it while it runs is refused until then. Returns when lemond reports the engine.
   */
  async rescan(recipe: string, backend: string): Promise<void> {
    const { host } = this;
    if (!host || !this.running) return;
    this.child!.kill('SIGHUP');
    const until = Date.now() + RESCAN_WITHIN_MS;
    while (Date.now() < until) {
      const info = await lemonadeInfo(host);
      if (info?.recipes?.[recipe]?.backends?.[backend]?.state === 'installed') return;
      await new Promise(resolve => setTimeout(resolve, READY_WAIT_MS));
    }
    throw new Error(`Lemonade does not see ${recipe} on ${backend}, though it was just installed.`);
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.host = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise(resolve => child.once('exit', resolve));
    await askToStop(child);
    await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 10_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}
