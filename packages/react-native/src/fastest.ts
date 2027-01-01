import { MTP_DRAFT_TOKENS } from '@ogai/router';
import type { RouteAgreement } from './agreement';

/**
 * The fastest settings for chat on a phone, and the test that finds the chip. Two things are kept apart: what each chip
 * runs best with is in chips.ts (llamaDeviceRow); the kind of phone here says which chips are worth trying, and which
 * one to use before they were measured. Pure: the app measures, and keeps the answer.
 */

export type MobileBackend = 'cpu' | 'htp' | 'opencl' | 'metal';
export type MobileDeviceClass = 'android-npu' | 'android-adreno' | 'android-low-ram' | 'iphone-recent' | 'iphone-older';

export interface MobileDeviceRow {
  /** The backend before a benchmark has run. */
  defaultBackend: MobileBackend;
  /** Backends a first-launch benchmark compares, in fallback order. */
  benchBackends: readonly MobileBackend[];
}

/**
 * The device table. Android stays on the CPU by default: it works on every phone, and the
 * benchmark moves it to the NPU or GPU only when that measures faster.
 */
const DEVICE_CLASSES: Record<MobileDeviceClass, MobileDeviceRow> = {
  'android-npu': { defaultBackend: 'cpu', benchBackends: ['cpu', 'htp', 'opencl'] },
  'android-adreno': { defaultBackend: 'cpu', benchBackends: ['cpu', 'opencl'] },
  'android-low-ram': { defaultBackend: 'cpu', benchBackends: ['cpu'] },
  'iphone-recent': { defaultBackend: 'metal', benchBackends: ['metal'] },
  'iphone-older': { defaultBackend: 'metal', benchBackends: ['metal'] }
};

/** Below this, an Android phone runs the CPU only: an accelerator's buffers do not fit. */
export const LOW_RAM_ANDROID_GB = 6;
/** iPhones with 8 GB or more (iPhone 15 Pro and later). */
export const RECENT_IPHONE_RAM_GB = 8;
export interface MobileDevice {
  platform: 'android' | 'ios';
  totalRamGb: number;
  /** A Qualcomm Hexagon NPU that llama.rn's HTP backend can use. */
  hasNpu: boolean;
  /** An Adreno GPU. llama.rn's OpenCL backend runs on Adreno only, never Mali. */
  hasAdreno: boolean;
}

export function classifyMobileDevice(device: MobileDevice): MobileDeviceClass {
  if (device.platform === 'ios') {
    return device.totalRamGb >= RECENT_IPHONE_RAM_GB ? 'iphone-recent' : 'iphone-older';
  }
  if (device.totalRamGb < LOW_RAM_ANDROID_GB) return 'android-low-ram';
  if (device.hasNpu) return 'android-npu';
  if (device.hasAdreno) return 'android-adreno';
  return 'android-low-ram';
}

/** The chips worth trying on this phone, and the one to use before they were measured. */
export const chipsToTry = (device: MobileDevice): MobileDeviceRow => DEVICE_CLASSES[classifyMobileDevice(device)];

export interface BackendBenchResult<B extends string = MobileBackend> {
  /** Where it ran: a llama.rn backend, or another engine's chip (LiteRT's 'npu' on a Tensor phone). */
  backend: B;
  /** Generation speed, or null when the backend failed to load or to run. */
  tokensPerSecond: number | null;
  /** How fast it read BENCH_QUESTION's page. Left out or null: not timed. */
  readTokensPerSecond?: number | null;
  /** What it said to BENCH_QUESTION. Left out: it was not asked. */
  answer?: string;
  /** Its scores against the CPU's, where the engine gives them. Counts instead of `answer`. */
  agreement?: RouteAgreement;
}

const PAGE = (
  'In the morning the baker opens the shop, lights the oven and puts out warm bread. ' +
  'The streets are quiet and the first bus comes past at seven. '
).repeat(14);

/**
 * Speed alone lets a fast, wrong chip win: all layers on an Adreno 730 gave garbled replies at full speed.
 * One fact, a page of about 450 tokens, then the fact again: a chip fails it whether it is wrong from the
 * first word or only after a read. Easy enough for a 256M model. Asked with temperature 0.
 */
export const BENCH_QUESTION = {
  prompt: `The secret word is Lisbon. ${PAGE}The secret word is`,
  tokens: 6,
  right: /\blisbon\b/i,
  /** Characters a right answer stays under. An engine that takes no token limit can say the word and then
   *  repeat the page until it is cut off (4,522 characters, Dimensity 9300+ NPU, 2026-12-27). */
  maxChars: 400
};

const isRight = (answer: string): boolean =>
  BENCH_QUESTION.right.test(answer) && answer.length <= BENCH_QUESTION.maxChars;

const cpuAnswer = <B extends string>(results: readonly BackendBenchResult<B>[]): string | undefined =>
  results.find(result => result.backend === 'cpu')?.answer;

/** Right, or word for word what the CPU said: a tiny model can lose the fact on every chip. */
function answersLikeTheCpu<B extends string>(
  result: BackendBenchResult<B>,
  results: readonly BackendBenchResult<B>[]
): boolean {
  if (result.backend === 'cpu') return true;
  if (result.agreement) return result.agreement.agrees;
  if (result.answer === undefined) return true;
  return isRight(result.answer) || result.answer.trim() === cpuAnswer(results)?.trim();
}

/** The chips that got it wrong where the CPU got it right: not to be offered. */
export function wrongBenchedBackends<B extends string = MobileBackend>(results: readonly BackendBenchResult<B>[]): B[] {
  const cpuKnew = isRight(cpuAnswer(results) ?? '');
  return results
    .filter(result => (result.agreement || cpuKnew) && !answersLikeTheCpu(result, results))
    .map(result => result.backend);
}

/**
 * The chips that could not be measured: they would not load, stopped, ran out of time, or did not run where
 * asked. Not the same as wrong: they said nothing, so nothing is known against their answers.
 */
export function unmeasuredBenchedBackends<B extends string = MobileBackend>(
  results: readonly BackendBenchResult<B>[]
): B[] {
  return results
    .filter(result => result.backend !== 'cpu' && result.tokensPerSecond === null)
    .map(result => result.backend);
}

/** One chat turn: the page a chip reads before its first word, and the reply it then writes. */
const TURN = { read: 450, write: 150 };

const turnSeconds = (result: BackendBenchResult<string>): number =>
  TURN.read / (result.readTokensPerSecond ?? 0) + TURN.write / (result.tokensPerSecond ?? 0);

/**
 * The backend that finishes a turn first, of those that ran and answer as the CPU does; the fallback when none did.
 * Writing speed alone picked the CPU of an Adreno 735 phone at 45.2 tokens a second over the GPU at 44.8, where the
 * GPU's first word came in 0.9 s and the CPU's in 1.4 s. Reading counts only when every chip was timed reading.
 */
export function fastestBenchedBackend<B extends string = MobileBackend>(
  results: readonly BackendBenchResult<B>[],
  fallback: B
): B {
  const able = results.filter(result => (result.tokensPerSecond ?? 0) > 0 && answersLikeTheCpu(result, results));
  const readTimed = able.every(result => (result.readTokensPerSecond ?? 0) > 0);
  const seconds = (result: BackendBenchResult<B>) =>
    readTimed ? turnSeconds(result) : 1 / (result.tokensPerSecond ?? 0);
  let best: BackendBenchResult<B> | null = null;
  for (const result of able) if (best === null || seconds(result) < seconds(best)) best = result;
  return best?.backend ?? fallback;
}

/** Choices the person made themselves. Each one wins over the table. */
export interface MobileSpeedOverrides {
  backend?: MobileBackend;
  mtp?: boolean;
  mtpDraftTokens?: number;
}

export interface MobileFastestSettingsInput {
  device: MobileDevice;
  /** The backend a benchmark measured fastest on this device, if one ran. */
  benchedBackend?: MobileBackend | null;
  overrides?: MobileSpeedOverrides;
}

export interface MobileFastestSettings {
  deviceClass: MobileDeviceClass;
  backend: MobileBackend;
  /** MTP stays off unless the person turns it on: llama.rn reprocesses the whole prompt each
   *  turn when the MTP draft shares the KV cache, so the first token gets slower from turn 2. */
  mtp: boolean;
  mtpDraftTokens: number;
}

/** The fastest llama.rn settings for this phone and model. The person's own choices win. */
export function fastestPhoneSettings(input: MobileFastestSettingsInput): MobileFastestSettings {
  const overrides = input.overrides ?? {};
  const deviceClass = classifyMobileDevice(input.device);
  const deviceRow = chipsToTry(input.device);
  const benched =
    input.benchedBackend && deviceRow.benchBackends.includes(input.benchedBackend) ? input.benchedBackend : null;
  const backend = overrides.backend ?? benched ?? deviceRow.defaultBackend;
  return {
    deviceClass,
    backend,
    mtp: overrides.mtp ?? false,
    mtpDraftTokens: overrides.mtpDraftTokens ?? MTP_DRAFT_TOKENS
  };
}

/** Q4_0 is the quant llama.cpp repacks best for ARM CPUs and the one HTP runs natively, so an
 *  Android phone on the CPU or the NPU downloads it when the catalog offers it. */
export function prefersQ4_0(platform: MobileDevice['platform'], backend: MobileBackend): boolean {
  return platform === 'android' && (backend === 'cpu' || backend === 'htp');
}
