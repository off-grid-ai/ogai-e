// Which chip each kind of work runs on here, and why not a better one: for an app that shows the choice and lets a
// person change it. It reads the same engines the server runs and asks them for their cards, so what an app shows is what
// a load does. An app keeps the person's setting; the rules stay here.
import fs from 'node:fs';
import path from 'node:path';
import {
  BACKEND_MODALITIES,
  INTEL_NPU_DRIVER_FLOOR,
  NVIDIA_DRIVER_FLOORS,
  backendChoicesFor,
  backendLadder,
  driverTooOld,
  type BackendChoice,
  type BackendFacts,
  type BackendModality,
  type BackendPreference,
  type BackendReason,
  type BackendStep,
  type EngineCandidate,
  type LoadSettings,
  type NativeBackend,
  type OnnxDevice
} from '@ogai/router';
import {
  chipsFor,
  engineBin,
  engineCards,
  npuProgram,
  readEngineFolder,
  type EngineFolder,
  type EnginePrograms
} from './lemonade.js';
import { hasNvidiaDriver, nvidiaDriver, nvidiaMemory, packChip, type CardMemory } from './machine.js';
import { INTEL_NPU, intelNpuDriver } from './npu.js';
import { onnxChipsHere } from './onnx.js';

/** The engines on this computer, as `serve` is given them. */
export interface EnginesHere {
  /** OGAI-E's own folder, or null when there is none. */
  engineDir: string | null;
  /** NVIDIA engines kept somewhere else. */
  programs?: EnginePrograms;
  /** NVIDIA's libraries for search and voices, kept somewhere else. */
  onnxCuda?: string;
  /** Whether NVIDIA engines can be downloaded here, and whether they were. */
  pack: BackendFacts['pack'];
}

/** What a load is asked, and what to tell the person about it. */
export interface ChipPlan {
  /** Every chip in the order it is tried. Empty when there is no engine for this work. */
  steps: BackendStep[];
  /** The chip that comes first, or undefined without an engine. */
  chip?: string;
  /** The chip that would come first had nothing failed since the start, so that a reply can say it ran somewhere else. */
  planned?: string;
  /** Why a better graphics chip was passed over. */
  why?: BackendReason;
  /** What to add to the load. Empty leaves the chip to the load itself, which tries the best ones first. */
  load: Pick<LoadSettings, 'device' | 'allow_fallbacks' | 'gpu_layers'>;
}

/** The driver versions a choice depends on. Reading one starts a program, so they are read when told to and kept. */
export class Drivers {
  /** `unknown` when there is a driver that does not say which. Null without one. */
  nvidia: string | null = null;
  intelNpu: string | null = null;

  /** Whether there is an NVIDIA driver. Looks at files only, so it holds before the first `read`. */
  hasNvidia(): boolean {
    return hasNvidiaDriver();
  }

  async read(): Promise<void> {
    [this.nvidia, this.intelNpu] = await Promise.all([
      nvidiaDriver().then(version => version ?? (this.hasNvidia() ? 'unknown' : null)),
      intelNpuDriver()
    ]);
  }
}

type Cards = Awaited<ReturnType<typeof engineCards>>;
type Small = 'tts' | 'embeddings';

const isSmall = (modality: BackendModality): modality is Small => modality === 'tts' || modality === 'embeddings';

/** The engine that does each kind of work. Clips are drawn by the picture engine. */
const ENGINE = {
  llm: 'llama',
  grounding: 'llama',
  decision: 'llama',
  image: 'sd',
  video: 'sd',
  stt: 'whisper'
} as const satisfies Record<Exclude<BackendModality, Small>, keyof EnginePrograms>;

const chipOf = (step: BackendStep | undefined): string | undefined => (step?.cpuOnly ? 'cpu' : step?.backend);

/** The Vulkan loader comes with a graphics driver. A picture engine built before it could list its cards says nothing
 *  when there is none. */
const lacksVulkan = (): boolean =>
  process.platform === 'win32' &&
  !fs.existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'vulkan-1.dll'));

export class ChipChoice {
  private readonly answers = new Map<string, Promise<Cards>>();
  private readonly failures: BackendFacts['demoted'] = {};

  constructor(
    private readonly here: () => EnginesHere,
    readonly drivers = new Drivers()
  ) {}

  /** Ask the engines for their cards again: one was added, a driver changed, or the computer woke up. */
  lookAgain(): void {
    this.answers.clear();
  }

  /** This chip stopped answering. This work leaves it until `tryAgain`. */
  failed(modality: BackendModality, chip: string): void {
    const chips = (this.failures[modality] ??= []);
    if (!chips.includes(chip as NativeBackend)) chips.push(chip as NativeBackend);
  }

  /** No graphics chip is used for this work until `tryAgain`. */
  leaveGpus(modality: BackendModality): void {
    for (const chip of ['cuda', 'vulkan', 'metal', INTEL_NPU]) this.failed(modality, chip);
  }

  tryAgain(modality?: BackendModality): void {
    for (const one of modality ? [modality] : BACKEND_MODALITIES) delete this.failures[one];
  }

  /** Whether there is an engine for this work. Looks at files only. */
  hasEngine(modality: Exclude<BackendModality, Small>): boolean {
    return this.engines(modality).length > 0;
  }

  /** What `preference`, the person's setting, comes to here. */
  async plan(modality: Exclude<BackendModality, Small>, preference: BackendPreference): Promise<ChipPlan> {
    const facts = await this.facts(modality);
    const engines = facts.engines[modality] ?? [];
    const steps = backendLadder(modality, preference, facts);
    const chip = chipOf(steps[0]);
    // An engine that would not start though its driver is there was still the plan. A chip that is not here never was.
    const before = engines.map(one =>
      one.reason?.code === 'probe-failed' ? { id: one.id, backend: one.backend, usable: true } : one
    );
    const planned = chipOf(
      backendLadder(modality, preference, { ...facts, demoted: {}, engines: { [modality]: before } })[0]
    );
    const gpus = engines.filter(({ backend }) => backend !== 'cpu');
    const passed = gpus[0] && (steps[0]?.cpuOnly || steps[0]?.engine !== gpus[0].id);
    const why = passed ? gpus.find(({ usable }) => !usable)?.reason : undefined;
    return {
      steps,
      ...(chip ? { chip } : {}),
      ...(planned ? { planned } : {}),
      ...(why ? { why } : {}),
      load: loadOn(preference, chip, (this.failures[modality]?.length ?? 0) > 0)
    };
  }

  /** The chips search or voices try here, best first. */
  small(modality: Small, preference: BackendPreference): OnnxDevice[] {
    return backendLadder(modality, preference, this.withoutEngines()).map(step => step.engine as OnnxDevice);
  }

  /** What a person can choose for each kind of work, and why not the rest. */
  async choices(): Promise<Record<BackendModality, BackendChoice[]>> {
    const facts = await this.facts();
    const rows = BACKEND_MODALITIES.map(modality => [modality, backendChoicesFor(modality, facts)] as const);
    return Object.fromEntries(rows) as Record<BackendModality, BackendChoice[]>;
  }

  async facts(modality?: BackendModality): Promise<BackendFacts> {
    const facts = this.withoutEngines();
    await Promise.all(
      (modality ? [modality] : BACKEND_MODALITIES).map(async one => {
        facts.engines[one] = isSmall(one) ? [] : await this.asked(one);
      })
    );
    return facts;
  }

  /** The graphics chip a chat model goes on when nobody names one, and its memory. A chat goes on the first card its
   *  engine lists, so that is the one a plan must fit, whatever else is in the computer. */
  async chatCard(): Promise<{ chip: 'cuda' | 'vulkan' | 'metal'; memory?: CardMemory } | undefined> {
    if (process.platform === 'darwin')
      return packChip(process.platform, process.arch, null) === 'metal' ? { chip: 'metal' } : undefined;
    const { steps } = await this.plan('llm', 'auto');
    const step = steps.find(({ backend, cpuOnly }) => !cpuOnly && (backend === 'cuda' || backend === 'vulkan'));
    if (!step) return undefined;
    const chip = step.backend as 'cuda' | 'vulkan';
    const { cards } = await this.cards(step.engine, 'llama', chip);
    const memory = cards.find(card => card.memory)?.memory ?? (chip === 'cuda' ? await nvidiaMemory() : null);
    return { chip, ...(memory ? { memory } : {}) };
  }

  private folder(): EngineFolder | undefined {
    const { engineDir, programs } = this.here();
    return engineDir && fs.existsSync(path.join(engineDir, 'engine.json'))
      ? readEngineFolder(engineDir, programs)
      : undefined;
  }

  private withoutEngines(): BackendFacts {
    const { engineDir, onnxCuda, pack } = this.here();
    const onnxChips = engineDir ? onnxChipsHere(engineDir, onnxCuda) : (['cpu'] as const);
    return {
      platform: process.platform,
      arch: process.arch,
      engines: {},
      nvidiaDriver: this.drivers.nvidia,
      pack,
      onnxCuda: smallOnCuda(onnxChips, this.drivers.nvidia, pack.installed),
      ...(process.platform === 'win32' && process.arch === 'arm64'
        ? {
            onnxQnn: onnxChips.some(chip => chip === 'hexagon')
              ? { usable: true }
              : { usable: false, reason: { code: 'not-installed' as const } }
          }
        : {}),
      onnxChips,
      demoted: this.failures
    };
  }

  /** The engines for this work, best first, and what can be said of each from its files and drivers alone. */
  private engines(modality: Exclude<BackendModality, Small>): EngineCandidate[] {
    const folder = this.folder();
    if (!folder) return [];
    const name = ENGINE[modality];
    const npu = name === 'llama' ? npuProgram(folder) : undefined;
    const built = chipsFor(folder, name).map(chip => [chip, engineBin(folder, name, chip)] as const);
    const gpus = built.filter(([chip]) => chip !== 'cpu');
    const found = [...gpus, ...(npu ? [[INTEL_NPU, npu] as const] : []), ...built.filter(([chip]) => chip === 'cpu')];
    return found.map(([chip, id]) => {
      const reason = this.ruledOut(chip, name);
      return { id, backend: chip as NativeBackend, usable: !reason, ...(reason ? { reason } : {}) };
    });
  }

  private ruledOut(chip: string, engine: keyof EnginePrograms): BackendReason | undefined {
    const { nvidia, intelNpu } = this.drivers;
    if (chip === 'cuda') {
      if (!this.drivers.hasNvidia()) return { code: 'no-device' };
      const need = NVIDIA_DRIVER_FLOORS.cuda12[process.platform as 'win32' | 'linux'];
      if (nvidia && need && driverTooOld(nvidia, need)) return { code: 'driver-too-old', have: nvidia, need };
    }
    if (chip === INTEL_NPU) {
      if (!intelNpu) return { code: 'no-device' };
      if (driverTooOld(intelNpu, INTEL_NPU_DRIVER_FLOOR))
        return { code: 'driver-too-old', have: intelNpu, need: INTEL_NPU_DRIVER_FLOOR, driver: 'Intel NPU' };
    }
    return chip === 'vulkan' && engine === 'sd' && lacksVulkan() ? { code: 'no-device' } : undefined;
  }

  /** The same, once each engine for a graphics card has said whether it finds one. */
  private async asked(modality: Exclude<BackendModality, Small>): Promise<EngineCandidate[]> {
    return Promise.all(
      this.engines(modality).map(async one => {
        if (!one.usable || (one.backend !== 'cuda' && one.backend !== 'vulkan')) return one;
        if (await this.findsCard(modality, one)) return one;
        // With NVIDIA's driver there, an engine that lists no card failed itself.
        const code = one.backend === 'cuda' ? ('probe-failed' as const) : ('no-device' as const);
        return { ...one, usable: false, reason: { code } };
      })
    );
  }

  /** Whisper can't list cards, so the engines beside it answer for the same chip, as they do when the server starts. */
  private async findsCard(
    modality: Exclude<BackendModality, Small>,
    { id, backend }: EngineCandidate
  ): Promise<boolean> {
    const engine = ENGINE[modality];
    if (engine !== 'whisper') return (await this.cards(id, engine, backend)).usable;
    const folder = this.folder();
    const beside = folder ? (['llama', 'sd'] as const).filter(name => chipsFor(folder, name).includes(backend)) : [];
    if (!folder || !beside.length) return true;
    const said = await Promise.all(beside.map(name => this.cards(engineBin(folder, name, backend), name, backend)));
    return said.some(({ usable }) => usable);
  }

  private cards(program: string, engine: 'llama' | 'sd', chip: string): Promise<Cards> {
    const answer = this.answers.get(program) ?? engineCards(program, engine, chip);
    this.answers.set(program, answer);
    return answer;
  }
}

/** Only what the person chose, or a chip that stopped answering, names a chip. */
function loadOn(preference: BackendPreference, chip: string | undefined, left: boolean): ChipPlan['load'] {
  if (preference === 'cpu' || (left && chip === 'cpu')) return { device: 'cpu', gpu_layers: 0 };
  if (left && chip) return { device: chip, allow_fallbacks: true };
  return preference === 'auto' ? {} : { device: preference, allow_fallbacks: true };
}

/** Search and voices on an NVIDIA card: these engines have to be built for it, and the driver new enough. */
function smallOnCuda(chips: readonly string[], driver: string | null, installed: boolean): BackendFacts['onnxCuda'] {
  const { platform } = process;
  if (platform !== 'win32' && platform !== 'linux') return { usable: false, reason: { code: 'no-device' } };
  if (!chips.includes('cuda')) return { usable: false, reason: { code: installed ? 'not-installed' : 'needs-pack' } };
  if (!driver) return { usable: false, reason: { code: 'no-device' } };
  const need = (platform === 'win32' ? NVIDIA_DRIVER_FLOORS.cuda12 : NVIDIA_DRIVER_FLOORS.cuda13)[platform];
  return driverTooOld(driver, need)
    ? { usable: false, reason: { code: 'driver-too-old', have: driver, need } }
    : { usable: true };
}
