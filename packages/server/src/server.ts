import fs from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GATEWAY_DEFAULT_PORT } from '@ogai/router';
import { Kev } from './kev/kev.js';
import { kevHome, KevRuntime, type KevSource } from './kev/runtime.js';
import { Gateway, listen } from './gateway.js';
import { engineEnv, LemonadeProcess, npuCache, npuProgram, readEngineFolder, type EnginePrograms } from './lemonade.js';
import { describeMachine, probeMachine, type PackChip } from './machine.js';
import type { MlxChoice } from './mlx-choice.js';
import { ensureMlxEnv, mlxLibrary, mlxPins, mlxReady } from './mlx.js';
import { IntelNpu } from './npu.js';
import { speakersProgram } from './speakers/run.js';
import { parakeetProgram } from './speech/parakeet.js';
import { espeakProgram } from './voice/espeak.js';
import { appleReader, windowsReader } from './pages/own.js';
import shipped from '../packs.json';
import {
  addonInstalled,
  checkManifest,
  ensureAddon,
  ensurePack,
  packKey,
  packBytes,
  readManifest,
  type InstalledPack,
  type PackManifest
} from './packs.js';
import { VllmProcess } from './vllm.js';

export interface ServeOptions {
  port?: number;
  hostname?: string;
  /** Where packs, models and settings live. Default: $OGAI_E_HOME or ~/.ogai-e. */
  home?: string;
  /** Pick the pack's graphics library instead of probing: cuda, vulkan or metal. */
  pack?: PackChip;
  /** Run the engines on this chip (cuda, vulkan, metal or cpu) instead of the one the pack was built for. */
  chip?: string;
  /** Use an engine folder already on disk (holds engine.json and lemond) instead of downloading a pack. */
  engineDir?: string;
  /** Engines kept outside that folder, such as an NVIDIA pack the app downloaded: used in place of the folder's own. */
  programs?: EnginePrograms;
  /** A pack manifest other than the packs.json shipped with this package. */
  manifest?: string;
  /** The ffmpeg that reads recordings other than 16 kHz mono WAV. Default: the one on the PATH. */
  ffmpeg?: string;
  /** The sherpa-onnx program that hears with Parakeet models. Default: the engine folder's own. */
  parakeet?: string;
  /** The eSpeak NG program that says how words of other languages sound. Default: the engine folder's own. */
  espeak?: string;
  /** Where Kev's Python comes from. Default: the engine folder's own, or fetched on first use where there is one. */
  kev?: KevSource;
  /** Which of a model's two copies was faster on this Mac, when it was measured before OGAI-E did it. */
  mlxKnown?: readonly MlxChoice[];
  apiKey?: string;
  maxLoaded?: number;
  /** vLLM for many requests at once: 'auto' (default) offers it on Linux and WSL 2 with an NVIDIA or AMD GPU and
   *  installs it on first use; 'off' never does. */
  vllm?: 'auto' | 'off';
  /** Share of GPU memory vLLM may take. Default 0.6, leaving room for llama.cpp and the other engines. */
  vllmGpuMemory?: number;
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  gateway: Gateway;
  lemonade: LemonadeProcess;
  vllm?: VllmProcess;
  http: http.Server;
  /** Stops the engines once the requests already running have finished. `finishWithinMs` ends the ones that take longer. */
  stop(options?: { finishWithinMs?: number }): Promise<void>;
}

export const defaultHome = (): string => process.env.OGAI_E_HOME ?? path.join(os.homedir(), '.ogai-e');

/** The packs this version downloads: packs.json, built in, so a single-file binary carries it too. */
export function shippedManifest(): PackManifest {
  return checkManifest(shipped as PackManifest, 'packs.json');
}

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(0)} MB`;

/** Download progress on one line, about every 2%. */
function progressLine(log: (line: string) => void, label: string): (done: number, total: number) => void {
  let shown = -1;
  return (done, total) => {
    const pct = Math.floor((done / total) * 50) * 2;
    if (pct === shown) return;
    shown = pct;
    if (process.stderr.isTTY)
      process.stderr.write(`\r${label} ${pct}% (${mb(done)} of ${mb(total)})${pct === 100 ? '\n' : ''}`);
    else if (pct % 10 === 0) log(`${label} ${pct}% (${mb(done)} of ${mb(total)})`);
  };
}

/** Says why a download waits, once for each reason, until bytes come again. */
function waitingLine(log: (line: string) => void): (why: string | undefined) => void {
  let said: string | undefined;
  return why => {
    if (why && why !== said) log(why);
    said = why;
  };
}

/** Start OGAI-E: the right engine pack for this machine, Lemonade on it, and the API in front. */
/** The pack add-on that carries the voice's CUDA engine. */
const VOICE_ADDON = 'kokoro-cuda';

export async function serve(options: ServeOptions = {}): Promise<RunningServer> {
  const log = options.log ?? ((line: string) => console.error(line));
  const home = options.home ?? defaultHome();
  fs.mkdirSync(home, { recursive: true });
  const machine = await probeMachine();
  let engineDir = options.engineDir;
  let build = 'local';
  let installed: InstalledPack | undefined;
  if (!engineDir) {
    const manifest: PackManifest = options.manifest ? readManifest(options.manifest) : shippedManifest();
    const chip = options.pack ?? machine.chip;
    const key = packKey(machine.platform, machine.arch, chip);
    const asset =
      manifest.packs[key] ??
      (chip !== 'vulkan' ? manifest.packs[packKey(machine.platform, machine.arch, 'vulkan')] : undefined);
    if (!asset) {
      throw new Error(`No OGAI-E engine pack for ${key} yet. Packs: ${Object.keys(manifest.packs).join(', ')}.`);
    }
    log(`OGAI-E on ${describeMachine(machine)}: engine pack ${asset.id} ${asset.version}`);
    const pack = await ensurePack(
      asset,
      home,
      progressLine(log, `Downloading ${asset.id} (${mb(packBytes(asset))}, SHA-256 checked)`),
      waitingLine(log)
    );
    engineDir = pack.engineDir;
    build = `${asset.id}-${asset.version}`;
    installed = pack;
  }
  const folder = readEngineFolder(engineDir, options.programs);
  const lemonade = new LemonadeProcess(folder, {
    workDir: path.join(home, 'lemonade'),
    maxLoaded: options.maxLoaded,
    chip: options.chip,
    log
  });
  const host = await lemonade.start();
  host.build = build;
  const vllm =
    options.vllm !== 'off' && machine.platform === 'linux'
      ? new VllmProcess({ home, gpuMemory: options.vllmGpuMemory ?? 0.6, log })
      : undefined;
  const vllmOffer = vllm ? await vllm.engines() : undefined;
  if (vllmOffer?.capability)
    log(
      `vLLM: on for ${vllmOffer.capability.devices.join(', ')} (installs on first use; picked when many requests run at once)`
    );
  else if (vllmOffer?.unavailable[0])
    log(`vLLM: off (${vllmOffer.unavailable[0].reason.detail ?? vllmOffer.unavailable[0].reason.code})`);
  // The voice on CUDA (Kokoros with cuDNN, 2.2 GB) is too big for every install: fetched on the first voice request.
  const voice = installed?.asset.addons?.[VOICE_ADDON];
  const voiceAddon =
    installed && voice && lemonade.chip === 'cuda' && !addonInstalled(installed, VOICE_ADDON)
      ? {
          engine: 'kokoro' as const,
          device: 'cuda' as const,
          bytes: voice.bytes,
          fetch: () => ensureAddon(installed, VOICE_ADDON, home),
          restart: async () => {
            await lemonade.stop();
            const fresh = await lemonade.start();
            fresh.build = build;
            return fresh;
          }
        }
      : undefined;
  const npu = new IntelNpu({
    program: npuProgram(folder),
    cacheDir: npuCache(path.join(home, 'lemonade')),
    env: engineEnv(folder),
    log
  });
  const kev = new Kev(new KevRuntime(engineDir, kevHome(home), options.kev), path.join(home, 'kev-models.json'), log);
  let mlxSeen = false;
  const pins = mlxPins(folder);
  const cache = path.join(home, 'lemonade', 'cache');
  const gateway = new Gateway({
    host,
    voiceAddon,
    kev,
    vllm: vllmOffer?.capability ? vllm : undefined,
    apiKey: options.apiKey,
    engines: folder,
    ffmpeg: options.ffmpeg,
    maxLoaded: options.maxLoaded,
    parakeet: options.parakeet ?? parakeetProgram(engineDir),
    espeak: options.espeak ?? espeakProgram(engineDir),
    speakers: speakersProgram(engineDir),
    pageReaders: [appleReader(engineDir), windowsReader()].filter(reader => reader !== undefined),
    about: {
      engine: 'ogai-e',
      pack: build,
      chip: lemonade.chip,
      machine: `${machine.platform}-${machine.arch}`,
      vllm: vllmOffer?.capability ? 'on' : 'off'
    },
    log,
    npu,
    cardMemory: (chip, work) => lemonade.cardMemory(chip, work),
    mlx: pins && {
      choices: path.join(home, 'mlx-choices.json'),
      known: options.mlxKnown,
      ready: () => mlxReady(cache, pins.pin),
      library: () => mlxLibrary(cache, pins.pin)
    },
    // MLX on Apple Silicon: build its environment from the pack's pins the first time an MLX model is used.
    prepare: async recipe => {
      if (recipe !== 'mlx' || mlxSeen || !pins) return false;
      await ensureMlxEnv(folder, cache, log);
      // It may also have been put there by the app while Lemonade ran.
      await lemonade.rescan('mlx', 'metal');
      mlxSeen = true;
      return true;
    }
  });
  const hostname = options.hostname ?? '127.0.0.1';
  const port = options.port ?? GATEWAY_DEFAULT_PORT;
  let server: http.Server;
  try {
    server = await listen(gateway, port, hostname);
  } catch (error) {
    await Promise.all([lemonade.stop(), vllm?.stop(), npu.stop(), kev.unload()]);
    throw error;
  }
  // Port 0 takes any free one, so the address comes from the server and not from what was asked.
  const url = `http://${hostname === '0.0.0.0' ? '127.0.0.1' : hostname}:${(server.address() as AddressInfo).port}`;
  return {
    url,
    gateway,
    lemonade,
    vllm,
    http: server,
    async stop({ finishWithinMs } = {}) {
      // Take no new connections, let the requests already running finish, then stop the engines.
      const closed = new Promise(resolve => server.close(resolve));
      const finished = gateway.drain();
      await (finishWithinMs === undefined
        ? finished
        : Promise.race([finished, delay(finishWithinMs, undefined, { ref: false })]));
      server.closeAllConnections();
      await closed;
      await Promise.all([lemonade.stop(), vllm?.stop(), npu.stop(), kev.unload()]);
    }
  };
}
