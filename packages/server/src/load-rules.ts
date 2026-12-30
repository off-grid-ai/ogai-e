// What the engine decides when the caller leaves a load setting out: one rule for each, with its reason. What the caller
// did set always wins.
import type { LoadSettings } from '@ogai/router';
import { usableCores } from './machine.js';

/** What the rules read of a model and of the computer it loads on. */
export interface LoadFacts {
  /** The model's own files by role (`main`, `mmproj`...). */
  files: Readonly<Record<string, string>>;
  totalRamBytes: number;
  logicalCores: number;
  /** The cores a container may use, when it is held to fewer than the computer has. */
  coreQuota: number | null;
}

/** Hybrid models (Qwen3.5, Bonsai 2) can't take their state back past a saved point. At llama.cpp's own 8192 tokens
 *  apart, any edit in a shorter conversation reads all of it again; this caps that at about 2K tokens. */
const CHECKPOINT_STEP = 2048;
/** Tokens an `mtp` model writes ahead: llama.cpp's own default, and over twice as fast in its tests (PR #22673). */
const MTP_AHEAD = 3;
/** Read this many tokens at once when several chats share a model: what llama.cpp's own batched-serving tests use. */
const SHARED_BATCH = 2048;
/** With fewer tokens for a picture, models that point at the screen click in the wrong place. */
const POINTING_IMAGE_TOKENS = 1024;
/** Models made to find things on a screen, by the names they are published under, without the dashes. */
const POINTERS = ['uitars', 'uimate', 'guiowl', 'aguvis', 'showui', 'cogagent', 'osatlas', 'ferretui', 'seeclick'];

function pointsAtScreens(file: string): boolean {
  const name = (file.split(/[\\/]/).at(-1) ?? file).toLowerCase();
  return /holo[-_ 1]/.test(name) || POINTERS.some(pointer => name.replace(/[-_ ]/g, '').includes(pointer));
}

/** llama-server keeps 8 GiB of prompts it has read. A computer with less than 32 GB gives it a quarter instead. */
function promptCacheMiB(totalRamBytes: number): number | undefined {
  const quarter = Math.floor(totalRamBytes / 2 ** 20 / 4);
  return quarter >= 8192 ? undefined : Math.max(1024, quarter);
}

/** llama.cpp counts the computer's cores, not the container's: more threads than the quota and each one is held back. */
function containerThreads({ logicalCores, coreQuota }: LoadFacts): number | undefined {
  return coreQuota === null ? undefined : Math.max(1, Math.floor(usableCores(logicalCores, coreQuota) / 2));
}

/** The settings a llama.cpp model loads with: the caller's, and a rule's for each one left out. */
export function fillIn(asked: LoadSettings, facts: LoadFacts): LoadSettings {
  const { main = '', mmproj } = facts.files;
  const shared = (asked.parallel ?? 1) > 1 && asked.batch === undefined && asked.micro_batch === undefined;
  const ruled: LoadSettings = {
    checkpoint_step: CHECKPOINT_STEP,
    prompt_cache_mib: promptCacheMiB(facts.totalRamBytes),
    threads: containerThreads(facts),
    ...(shared ? { batch: SHARED_BATCH, micro_batch: SHARED_BATCH } : {}),
    ...(mmproj && pointsAtScreens(main) ? { image_min_tokens: POINTING_IMAGE_TOKENS } : {})
  };
  const settings: LoadSettings = { ...ruled, ...given(asked) };
  if (settings.speculative?.kind === 'mtp') settings.speculative = { max: MTP_AHEAD, ...given(settings.speculative) };
  return given(settings);
}

/** Only what has a value: a setting sent as undefined was left out. */
function given<T extends object>(settings: T): T {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as T;
}
