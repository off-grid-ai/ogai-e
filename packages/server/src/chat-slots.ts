// How many chats a llama.cpp model answers at once: the router's own slot plan (llmSlotPlan), from the free memory
// and the model's KV shape, instead of a fixed count. Lemonade takes at most 8 through its
// parallel_requests option, so a bigger plan reaches llama-server as -np with one shared context pool.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GGUF_HEADER_BYTES,
  ggufKvShape,
  llmSlotPlan,
  type LlmSlotInput,
  type LlmSlotPlan,
  type LoadSettings
} from '@ogai/router';
import { freeRamMB, nvidiaMemory, type CardMemory } from './machine.js';

/** The context each chat may use: what Lemonade gives a llama.cpp chat model on its own. */
export const CHAT_CONTEXT = 32_768;
/** Chat's share of the card's free memory; the rest stays for image, video and speech on the same card. */
const CHAT_MEMORY_SHARE = 0.5;
/** Chats at once an f16 cache must reach before a q8_0 cache is worth its cost to each chat's speed: the 8 every
 *  chat model ran before slot sizing. */
const F16_SLOT_FLOOR = 8;

/** A Mac's graphics chip may use about three quarters of its memory. */
const METAL_SHARE = 0.75;
/** What a hybrid model (Qwen3.5) keeps for each chat beside the shared context, in MB. */
const RECURRENT_CHAT_MB = 64;

/** What the plan reads of the model and of the memory it loads into. */
export type ChatRoom = Pick<
  LlmSlotInput,
  'platform' | 'totalMemoryGb' | 'freeMemoryMB' | 'weightsMB' | 'kvShape' | 'architecture'
>;

/** Load settings whose count of chats is settled. */
export type SettledLoad = Omit<LoadSettings, 'parallel'> & { parallel?: number };

/** Whether the caller left the count of chats to the engine. */
export const countsChats = (parallel: LoadSettings['parallel']): boolean =>
  parallel !== undefined && typeof parallel !== 'number';

/** The caller's settings with the count of chats this memory holds, their shared context and its format, and the most
 *  chats it could hold. */
export function planChats(asked: LoadSettings, room: ChatRoom): { settings: SettledLoad; most: number } {
  const { parallel, kv_cache: kv, speculative, flash_attention: flash, ...rest } = asked;
  const chosen = typeof kv === 'object' ? kv.k : kv;
  const plan = llmSlotPlan({
    mode: 'team',
    ...room,
    ctxSize: asked.context ?? CHAT_CONTEXT,
    // A DFlash or EAGLE head writes ahead for one chat only.
    speculativeDecoding: speculative?.kind === 'eagle3' ? 'dflash' : speculative?.kind,
    recurrentSlotMB: RECURRENT_CHAT_MB,
    kvCacheType: chosen,
    // A smaller format needs flash attention, so a caller who turned that off gets fewer chats instead.
    kvCacheTypeExplicit: chosen !== undefined || flash === false,
    requestedSlots: typeof parallel === 'object' ? parallel.up_to : undefined
  });
  const { slots, poolCtx, most, cache } = settle(plan, kv, flash === false, asked.context ?? CHAT_CONTEXT);
  return {
    most,
    settings: {
      ...rest,
      ...(speculative ? { speculative } : {}),
      ...(flash !== undefined ? { flash_attention: flash } : {}),
      ...(cache ? { kv_cache: cache } : {}),
      context: poolCtx,
      parallel: slots,
      ...(slots > 1 ? { shared_context: true } : {})
    }
  };
}

function settle(
  plan: LlmSlotPlan,
  asked: LoadSettings['kv_cache'],
  exactOnly: boolean,
  context: number
): { slots: number; poolCtx: number; most: number; cache: LoadSettings['kv_cache'] } {
  const packed = plan.kv.k !== 'f16' || plan.kv.v !== 'f16';
  if (packed && exactOnly && asked === undefined) return { slots: 1, poolCtx: context, most: 1, cache: undefined };
  const kept = typeof asked === 'object' && asked.k === plan.kv.k;
  return {
    slots: plan.slots,
    poolCtx: plan.poolCtx,
    most: plan.maxSlots,
    cache: kept ? asked : packed || asked !== undefined ? plan.kv : undefined
  };
}

/** The room for chats on this chip, now. Ask with the model itself out of memory. When a card does not say what it has
 *  free, nothing is guessed from the computer's memory: the chats then share the one context that was asked for. */
export async function chatRoom(
  files: readonly string[],
  device: string | undefined,
  cardMemory: (chip: string) => Promise<CardMemory | undefined>
): Promise<ChatRoom> {
  const found = files.flatMap(file => (path.isAbsolute(file) ? file : (checkpointFile(file) ?? [])));
  const shape = found[0] ? shapeOf(found[0]) : null;
  const model = {
    weightsMB:
      found.reduce((sum, file) => sum + (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0), 0) / 2 ** 20,
    kvShape: shape ?? undefined,
    architecture: shape?.architecture
  };
  // An Intel Mac runs chat on the processor, so its memory is counted as any other computer's.
  const mac = process.platform === 'darwin' && process.arch === 'arm64';
  if (!mac && device !== 'cpu') {
    const card = device === 'cuda' ? await nvidiaMemory() : device && (await cardMemory(device));
    return {
      platform: device === 'cuda' ? 'cuda' : 'other',
      ...model,
      ...(card ? { totalMemoryGb: card.totalMB / 1024, freeMemoryMB: card.freeMB } : {})
    };
  }
  const totalMB = os.totalmem() / 2 ** 20;
  const free = await freeRamMB();
  return {
    platform: mac ? 'apple-unified' : 'other',
    ...model,
    totalMemoryGb: totalMB / 1024,
    freeMemoryMB: mac ? Math.min(totalMB * METAL_SHARE, free) : free
  };
}

function shapeOf(file: string): ReturnType<typeof ggufKvShape> {
  try {
    return ggufKvShape(header(file));
  } catch {
    return null;
  }
}

/** A llama.cpp chat model's load: slots, the shared context pool, and the KV types when they are not f16. */
export interface ChatLoad {
  slots: number;
  ctx: number;
  llamacppArgs: string;
}

/** The Hugging Face hub cache, where Lemonade keeps every model it pulls. */
export function hubCache(env: NodeJS.ProcessEnv = process.env): string {
  return env.HF_HUB_CACHE ?? path.join(env.HF_HOME ?? path.join(os.homedir(), '.cache', 'huggingface'), 'hub');
}

/** Where Lemonade keeps a checkpoint ("org/repo:file.gguf") it pulled: the Hugging Face hub cache. */
export function checkpointFile(checkpoint: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const [repo, file] = checkpoint.split(':');
  if (!repo || !file?.endsWith('.gguf')) return undefined;
  const snapshots = path.join(hubCache(env), `models--${repo.replaceAll('/', '--')}`, 'snapshots');
  let revisions: string[];
  try {
    revisions = fs.readdirSync(snapshots);
  } catch {
    return undefined;
  }
  return revisions.map(rev => path.join(snapshots, rev, file)).find(candidate => fs.existsSync(candidate));
}

function header(file: string): Uint8Array {
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(Math.min(GGUF_HEADER_BYTES, fs.fstatSync(fd).size));
    fs.readSync(fd, bytes, 0, bytes.length, 0);
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

/** The slot plan for a chat model on this machine's NVIDIA card; undefined without a card or a readable model. */
export async function nvidiaChatLoad(checkpoint: string | undefined): Promise<ChatLoad | undefined> {
  const file = checkpoint && checkpointFile(checkpoint);
  if (!file) return undefined;
  const memory = await nvidiaMemory();
  const shape = memory ? ggufKvShape(header(file)) : null;
  if (!memory || !shape) return undefined;
  const input: LlmSlotInput = {
    mode: 'team',
    platform: 'cuda',
    totalMemoryGb: memory.totalMB / 1024,
    freeMemoryMB: memory.freeMB * CHAT_MEMORY_SHARE,
    weightsMB: fs.statSync(file).size / 2 ** 20,
    ctxSize: CHAT_CONTEXT,
    kvShape: shape,
    architecture: shape.architecture
  };
  // An f16 cache keeps each chat at full speed; q8_0 only when f16 would serve fewer chats than we always have.
  const f16 = llmSlotPlan({ ...input, kvCacheType: 'f16', kvCacheTypeExplicit: true });
  const plan = f16.slots >= F16_SLOT_FLOOR ? f16 : llmSlotPlan(input);
  const kv = plan.kv.k === 'f16' && plan.kv.v === 'f16' ? '' : ` -ctk ${plan.kv.k} -ctv ${plan.kv.v}`;
  return { slots: plan.slots, ctx: plan.poolCtx, llamacppArgs: `-np ${plan.slots} --kv-unified${kv}` };
}
