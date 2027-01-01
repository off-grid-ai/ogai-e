import { NativeModules, Platform } from 'react-native';
import { llamaDeviceRow, type LlamaChip } from './chips';
import { crashesOf } from './crashes';
import type { Ask, Loaded } from './engine';
import { OgaiError } from './errors';
import { filesIfInstalled } from './files';
import { modelShare } from './room';
import { copiesWeights } from './ggufFile';
import type { LoadSettings } from './settings';

/** Whether a chat model fits in the memory this phone has now, checked before the model it replaces is let go. */

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export interface Memory {
  /** What this app may still take. */
  available: number;
  /** Pages the whole phone can hand out, when it says (iPhone). */
  onPhone?: number;
  total: number;
}
type OgaiMemoryModule = {
  memory?: () => Promise<{ availableBytes: number; phoneAvailableBytes?: number; totalBytes: number }>;
};

/** Memory right now, or undefined where nothing says: an app built without this package's native half. */
export async function memoryNow(): Promise<Memory | undefined> {
  const native = NativeModules.OgaiDevice as OgaiMemoryModule | undefined;
  const said = await native?.memory?.().catch(() => undefined);
  // The iPhone simulator says 0, which is no answer.
  if (!said?.availableBytes) return undefined;
  const { availableBytes, phoneAvailableBytes: onPhone, totalBytes: total } = said;
  return onPhone
    ? { available: Math.min(availableBytes, onPhone), onPhone, total }
    : { available: availableBytes, total };
}

const PART = /-\d{5}-of-(\d{5})\.gguf$/i;

/** A model's size: every part of one that comes in parts. 0 when the files don't say. */
export async function sizeOf(path: string): Promise<number> {
  const at = path.lastIndexOf('/');
  const name = path.slice(at + 1);
  const start = PART.test(name) ? name.replace(PART, '') : undefined;
  const mine = (file: string): boolean =>
    start === undefined ? file === name : PART.test(file) && file.replace(PART, '') === start;
  const found = await filesIfInstalled()
    ?.readDir(path.slice(0, at))
    .catch(() => []);
  return (found ?? []).filter(file => mine(file.name)).reduce((sum, file) => sum + Number(file.size ?? 0), 0);
}

/** Read from the file as it goes, not copied: the least memory a model can take, and slower. */
const LOW_MEMORY = { map_weights: true, repack: false } as const;
const isLowMemory = ({ map_weights, repack }: LoadSettings): boolean => map_weights === true && repack === false;

/** The conversation's memory per 1,024 tokens, as a share of the weights: about 1 GB for a 4 GB model at 4,096. */
const CONVERSATION_SHARE = { exact: 0.06, small: 0.03 };
/** Left for the app and the system after a load. */
const HEADROOM = 200 * MB;
/** A copy takes a little more than the file. */
const COPY_OVERHEAD = 1.2;

/**
 * What Android frees by closing background apps before it kills the app in front. 7 GB phones loaded K2 Horizon 3.7B as
 * a copy (about 4.4 GB with its conversation) with a median 3.0 GB free, and crashed with 1.9 GB free. A phone under
 * 6 GB has nothing to spare: a Galaxy A52s closed every background app and still killed the app 1.2 GB into a copy, with
 * 2.1 GB free at the start (Test Lab, 26 Dec 2026).
 */
const freedByAndroid = (total: number): number => (Platform.OS === 'android' && total / GB >= 6 ? GB : 0);

/** The largest download, in GB (1e9), for each GiB of memory, that loads at all: a 12 GB iPhone takes up to 8.4 GB. It
 *  runs a 5.6 GB model with 6.0 GB free. The model lists of an app read "Too big" by the same numbers. */
const LARGEST_SHARE = { ios: 0.7, android: 0.62 };

/** What models may take when the caller does not say. */
const usualLimit = (total: number): number => total * modelShare(total / GB);

interface Need {
  fits: boolean;
  needs: number;
  free: number;
}
interface ChatSize {
  model: number;
  projector: number;
  tokens: number;
  /** The conversation is kept in full precision (f16). */
  exact: boolean;
}

const conversationOf = ({ tokens, exact }: ChatSize, weights: number): number =>
  (tokens / 1024) * weights * (exact ? CONVERSATION_SHARE.exact : CONVERSATION_SHARE.small);

/** A chat model, as an app describes it before it loads. */
export interface ChatModelSize {
  engine: 'llama' | 'litert' | 'mlx';
  bytes: number;
  projectorBytes?: number;
  context: number;
  batch: number;
  /** Full precision (f16) when not given. */
  kvCache?: string;
  /** The chip it is asked to run on. */
  chip: LlamaChip;
  /** The .gguf file's header (modelInfo). Without it the size comes from the file alone. */
  header?: Readonly<Record<string, unknown>> | null;
}

/**
 * A llama.cpp model whose header can't be read, per byte of file. Any chip but the CPU keeps working buffers in the
 * phone's memory on top of the weights: a chat and a picture model counted as 8.2 GB took 11.4 (14 Jul 2026).
 */
const BY_FILE = { cpu: 1.5, otherChip: 2.2 };
/** LiteRT on Android, per byte of file: Gemma 4 E4B took 4.8 GB for 3.4 GB at 4,096 tokens (OnePlus Nord 5, 30 Dec 2026). */
const LITERT_ANDROID = 1.5;
/** The conversation and the working memory of a llama.cpp model, from its header. Undefined when it does not say. */
function conversationFromHeader({ header, context, batch, kvCache }: ChatModelSize): number | undefined {
  const architecture = header?.['general.architecture'];
  if (typeof architecture !== 'string') return undefined;
  const number = (field: string): number | undefined => {
    const parsed = Number(header?.[`${architecture}.${field}`] ?? Number.NaN);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };
  const blocks = number('block_count');
  const heads = number('attention.head_count');
  const kvHeads = number('attention.head_count_kv') ?? heads;
  const embedding = number('embedding_length');
  const key = number('attention.key_length') ?? (embedding && heads ? embedding / heads : undefined);
  const value = number('attention.value_length') ?? key;
  if (!blocks || !kvHeads || !embedding || !key || !value) return undefined;
  const tokens = Math.min(context, number('attention.sliding_window') ?? context);
  const perNumber = kvCache === 'q4_0' ? 18 / 32 : kvCache === 'q8_0' ? 34 / 32 : 2;
  return blocks * tokens * kvHeads * (key + value) * perNumber + ((number('vocab_size') ?? 0) + embedding) * batch * 4;
}

/** About how much memory a chat model holds once loaded, in MB: what it counts as beside the others. */
export function chatMemoryMB(chat: ChatModelSize): number {
  const { engine, bytes: model, projectorBytes: projector = 0, chip } = chat;
  // All its weights, its engine and a 4,096-token conversation.
  if (engine === 'mlx') return Math.ceil(1024 + model / MB);
  // An iPhone keeps LiteRT weights in mapped files, so the file barely counts: Gemma 4 E4B (3.66 GB) peaked at 1.54 GB
  // and Qwen3 0.6B (0.61 GB) at 2.02 GB at 4,096 tokens (iPhone 17 Pro Max, 29 Dec 2026). This stays above both.
  if (engine === 'litert')
    return Math.ceil(Platform.OS === 'ios' ? 2048 + model / MB / 10 : ((model + projector) * LITERT_ANDROID) / MB);
  const conversation = conversationFromHeader(chat);
  if (conversation !== undefined) return Math.ceil(((model + projector + conversation) * 1.1) / MB);
  return Math.ceil(((model + projector) * (chip === 'cpu' ? BY_FILE.cpu : BY_FILE.otherChip)) / MB);
}

function check(size: ChatSize, copied: boolean, now: Memory, back: number, limit: number | undefined): Need {
  const { model, projector } = size;
  const weights = model * (copied ? COPY_OVERHEAD : 1);
  const conversation = conversationOf(size, weights);
  const all = weights + conversation + projector + HEADROOM;
  const available = now.available + back;
  if (copied) {
    const free = available + freedByAndroid(now.total);
    return { fits: free > weights + conversation + HEADROOM, needs: weights + conversation + HEADROOM, free };
  }
  // Pages of a mapped file can be dropped and read again, so only the rest has to fit in what is free. Android gives
  // up what other apps hold for them too.
  const free = Platform.OS === 'android' ? Math.max(available, limit ?? usualLimit(now.total)) : available;
  const share = LARGEST_SHARE[Platform.OS === 'ios' ? 'ios' : 'android'];
  if ((model + projector) / 1e9 >= (now.total / GB) * share) return { fits: false, needs: all, free };
  // A GPU holds on to the pages it uses, so an iPhone short of pages closes the app.
  if (now.onPhone !== undefined && now.onPhone + back <= all)
    return { fits: false, needs: all, free: now.onPhone + back };
  const needs = conversation + projector + HEADROOM;
  return { fits: free > needs, needs, free };
}

const gb = (bytes: number, round: (n: number) => number): string => (round((bytes / GB) * 10) / 10).toFixed(1);

/** The need rounds up and what is free rounds down, so the words can never read as if it fits. */
function tooBig({ needs, free }: Need, tokens: number): OgaiError {
  return new OgaiError(
    `Not enough memory: this model needs about ${gb(needs, Math.ceil)} GB of memory and ${gb(free, Math.floor)} GB is free. ` +
      `Close other apps, choose a smaller model, or lower the context length (now ${tokens.toLocaleString()}).`,
    507,
    [],
    'not_enough_memory'
  );
}

const filesOf = (
  path: string,
  projectorPath?: string
): Promise<[model: number, projector: number, repacked: boolean]> =>
  Promise.all([sizeOf(path), projectorPath ? sizeOf(projectorPath) : 0, copiesWeights(path)]);

/** A llama.cpp chat model about to load. */
export interface ChatToLoad {
  path: string;
  projectorPath?: string | undefined;
  context: number;
  kvCache?: string;
  /** What models may take, in MB (modelLimitMB). */
  limitMB?: number;
}

/** Why this model would not load once `backMB` more is free, in the words of its load, or undefined when it would. */
export async function chatRefusal(chat: ChatToLoad, backMB: number): Promise<string | undefined> {
  const [now, [model, projector, repacked]] = await Promise.all([memoryNow(), filesOf(chat.path, chat.projectorPath)]);
  if (!now || !model) return undefined;
  const size = { model, projector, tokens: chat.context, exact: (chat.kvCache ?? 'f16') === 'f16' };
  const limit = chat.limitMB === undefined ? undefined : chat.limitMB * MB;
  const mapped = check(size, false, now, backMB * MB, limit);
  if (mapped.fits || (repacked && check(size, true, now, backMB * MB, limit).fits)) return undefined;
  return tooBig(mapped, size.tokens).message;
}

/** What the model in memory gives back when it goes. One read from its file holds only pages that count as free. */
async function comesBack(held: Loaded | undefined): Promise<number> {
  if (!held) return 0;
  const { model, engine } = held;
  const [weights, projector] = await Promise.all([
    engine.lowMemory ? 0 : sizeOf(model.path),
    model.mmprojPath && (engine.vision || engine.audio) ? sizeOf(model.mmprojPath) : 0
  ]);
  return weights + projector;
}

/** A model that ran the phone out of memory as a copy is read from its file from then on. */
export async function settingsAfterCrash(path: string, asked: LoadSettings): Promise<LoadSettings> {
  return (await crashesOf(path)).includes('copy') ? { ...asked, ...LOW_MEMORY } : asked;
}

/**
 * How to load this model in the memory there is: as it was asked for, or read from its file when a copy does not fit.
 * Rejects with the code 'not_enough_memory' when it fits neither way, unless the request says `force`.
 */
export async function makeItFit(ask: Ask, held: Loaded | undefined): Promise<LoadSettings> {
  const { model, settings, plan } = ask;
  const start = await settingsAfterCrash(model.path, settings);
  const [now, [bytes, projector, repacked]] = await Promise.all([memoryNow(), filesOf(model.path, model.mmprojPath)]);
  if (!now || !bytes) return start;
  const back = await comesBack(held);
  const kv = settings.kv_cache;
  const size = {
    model: bytes,
    projector,
    tokens: settings.context ?? model.ctx,
    exact:
      !llamaDeviceRow(plan.steps[0].device as LlamaChip).quantizedKv || (typeof kv === 'string' ? kv : kv?.k) === 'f16'
  };
  const limit = settings.memory_limit_mib === undefined ? undefined : settings.memory_limit_mib * MB;
  const copied = repacked && !isLowMemory(start);
  const need = check(size, copied, now, back, limit);
  if (need.fits) return start;
  if (copied) {
    const mapped = check(size, false, now, back, limit);
    if (mapped.fits || ask.force) return { ...start, ...LOW_MEMORY };
  }
  if (ask.force) return start;
  throw tooBig(need, size.tokens);
}

/** Longest wait, and what counts as the memory being back. */
const BACK = { limitMs: 2500, everyMs: 120, bytes: 200 * MB };

/**
 * An engine says it let a model go before the system has the pages. A load that starts at once stacks both models'
 * memory: a reload with about 2 GB free ground to 0 tokens a second and died (OnePlus Nord 5, 14 Jul 2026).
 */
export async function untilBack(before: Memory | undefined): Promise<void> {
  if (!before) return;
  for (let waited = 0; waited < BACK.limitMs; waited += BACK.everyMs) {
    await new Promise<void>(resolve => setTimeout(resolve, BACK.everyMs));
    const now = await memoryNow();
    if (!now || now.available - before.available >= BACK.bytes) return;
  }
}
