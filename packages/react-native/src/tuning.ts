import { loadLlamaModelInfo } from '@ogai/llama.rn';
import { NativeModules, Platform } from 'react-native';
import { GPU_MIN_MEMORY_GB } from './chips';
import { threadsFor } from './cores';
import { filesIfInstalled } from './files';
import type { LoadSettings } from './settings';

/**
 * What a load gets when the caller left it open, worked out from this phone: threads, how the weights are read, the
 * memory for prompts already read, and how much of a model goes on the GPU.
 */

const GB = 1024 ** 3;

/** Measured on an A19 Pro (2 performance + 4 efficiency cores), Qwen 3.5 0.8B on the CPU: 2 threads 34 tok/s,
 *  4 threads 41-44, 6 threads 35. The two performance cores alone leave speed unused; all six oversubscribe. */
const IPHONE_THREADS = 4;

/** For a phone that does not say how fast its cores are. */
const USUAL_THREADS = 4;

/** No phone has more cores than this. */
const CORES = Array.from({ length: 16 }, (_, core) => core);

async function readCores(file: string): Promise<number[]> {
  const fs = filesIfInstalled();
  if (!fs) return [];
  const read = (core: number): Promise<number> =>
    fs.readFile(`/sys/devices/system/cpu/cpu${core}/${file}`, 'utf8').then(
      text => Number.parseInt(text.trim(), 10),
      () => Number.NaN
    );
  return Promise.all(CORES.map(read));
}

let threads: Promise<number> | undefined;

/** The threads a model runs on when a request does not say. */
export function inferenceThreads(): Promise<number> {
  threads ??= (async () => {
    if (Platform.OS === 'ios') return IPHONE_THREADS;
    const counted =
      threadsFor(await readCores('cpu_capacity'), 'cpu_capacity') ||
      threadsFor(await readCores('cpufreq/cpuinfo_max_freq'), 'cpuinfo_max_freq');
    // One worker means the numbers told us nothing useful.
    return counted >= 2 ? counted : USUAL_THREADS;
  })();
  return threads;
}

/**
 * GGUF `general.file_type` values whose weights llama.cpp repacks for ARM CPUs (ggml-cpu/repack.cpp): Q4_0, Q8_0, Q2_K,
 * Q4_K_S/M, Q5_K_S/M, Q6_K, IQ4_NL, MXFP4, PTQ1_0.
 */
const REPACKED: ReadonlySet<number> = new Set([2, 7, 10, 14, 15, 16, 17, 18, 25, 38, 143]);

const fileTypes = new Map<string, Promise<number>>();
/** The main kind of number a .gguf file holds, as its header says. A file does not change under its path. */
function fileTypeOf(path: string): Promise<number> {
  let type = fileTypes.get(path);
  if (!type) {
    type = loadLlamaModelInfo(path).then(
      header => Number((header as Record<string, unknown>)['general.file_type'] ?? Number.NaN),
      () => Number.NaN
    );
    fileTypes.set(path, type);
  }
  return type;
}

/**
 * Whether loading copies the whole model into memory: an Android CPU repacks these weights, whether or not the file is
 * mapped. The system then counts all of it against the app.
 */
export async function copiesWeights(path: string): Promise<boolean> {
  return Platform.OS === 'android' && REPACKED.has(await fileTypeOf(path));
}

interface Memory {
  /** What this app may still take. */
  available: number;
  total: number;
}
type OgaiMemoryModule = {
  memory?: () => Promise<{ availableBytes: number; phoneAvailableBytes?: number; totalBytes: number }>;
};

/** Memory right now, or undefined in an app built without this package's native half. */
async function memoryNow(): Promise<Memory | undefined> {
  const native = NativeModules.OgaiDevice as OgaiMemoryModule | undefined;
  const said = await native?.memory?.().catch(() => undefined);
  if (!said) return undefined;
  const { availableBytes, phoneAvailableBytes, totalBytes } = said;
  return { available: Math.min(availableBytes, phoneAvailableBytes || availableBytes), total: totalBytes };
}

/** Below this a phone reads the file through pages the system can drop, beside the copy. */
const LOW_MEMORY_GB = 6;

/** Share of free memory for prompts already read, and its bounds. With little free, the model needs it all. */
const PROMPT_CACHE = { share: 0.05, minMiB: 64, maxMiB: 512, floorMiB: 1024 };

function promptCacheMiB(availableBytes: number): number {
  const free = availableBytes / 1024 ** 2;
  if (free < PROMPT_CACHE.floorMiB) return 0;
  return Math.min(PROMPT_CACHE.maxMiB, Math.max(PROMPT_CACHE.minMiB, Math.round(free * PROMPT_CACHE.share)));
}

/** The settings a caller left out, for this phone and this file. */
export async function tuned(path: string, asked: LoadSettings): Promise<LoadSettings> {
  const memory = await memoryNow();
  const lowMemory = memory !== undefined && memory.total / GB < LOW_MEMORY_GB;
  return {
    threads: await inferenceThreads(),
    // Mapping gains nothing for weights that are copied anyway.
    map_weights: asked.map_weights ?? (lowMemory || !(await copiesWeights(path))),
    ...(memory ? { prompt_cache_mib: promptCacheMiB(memory.available) } : {}),
    ...asked
  };
}

/** Kept free beside the weights on a GPU: the compute graph, the conversation, the app and the system. An iPhone GPU
 *  that runs out returns no buffer, and the app crashes on it. */
const GPU_RESERVE = 1.6 * GB;

/** Android: layers for a model that does not fit in free memory. The caps came from freezes on Adreno phones. */
const ANDROID_LAYERS: readonly { upToGb: number; layers: number }[] = [
  { upToGb: GPU_MIN_MEMORY_GB, layers: 0 },
  { upToGb: 8, layers: 12 },
  { upToGb: Infinity, layers: 24 }
];

/**
 * How many of the layers asked for go on the GPU. A model split between the GPU and the CPU is no faster than the CPU
 * alone (Galaxy S24, 12 of 24 layers), so on Android one that fits goes on whole and the caps hold back the rest.
 */
export function layersThatFit(
  os: 'ios' | 'android',
  asked: number,
  memory: { total: number; available?: number; model?: number }
): number {
  const { total, available, model } = memory;
  const room = available && model ? available - GPU_RESERVE : undefined;
  if (os === 'android') {
    const most = ANDROID_LAYERS.find(({ upToGb }) => total / GB <= upToGb)?.layers ?? 0;
    if (most > 0 && (room === undefined || model! <= room)) return asked;
    return Math.min(asked, most);
  }
  if (total / GB <= 4) return 0;
  if (room === undefined || model! <= room) return asked;
  return room <= 0 ? 0 : Math.floor(asked * (room / model!));
}

const PART = /-\d{5}-of-(\d{5})\.gguf$/i;

/** A model's size: every part of one that comes in parts. Undefined when the files don't say. */
async function sizeOf(path: string): Promise<number | undefined> {
  const at = path.lastIndexOf('/');
  const name = path.slice(at + 1);
  const start = PART.test(name) ? name.replace(PART, '') : undefined;
  const mine = (file: string): boolean =>
    start === undefined ? file === name : PART.test(file) && file.replace(PART, '') === start;
  const found = await filesIfInstalled()
    ?.readDir(path.slice(0, at))
    .catch(() => []);
  return found?.filter(file => mine(file.name)).reduce((sum, file) => sum + Number(file.size ?? 0), 0) || undefined;
}

/** `asked` layers of a chat model on this phone's GPU, held back to what fits beside its picture reader. */
export async function gpuLayersFor(asked: number, path: string, projector?: string): Promise<number> {
  const memory = await memoryNow();
  if (!memory) return asked;
  const [model, beside = 0] = await Promise.all([sizeOf(path), projector ? sizeOf(projector) : undefined]);
  return layersThatFit(Platform.OS === 'ios' ? 'ios' : 'android', asked, {
    total: memory.total,
    // The iPhone simulator says 0, which is no answer.
    ...(memory.available > 0 ? { available: Math.max(1, memory.available - beside) } : {}),
    ...(model ? { model } : {})
  });
}
