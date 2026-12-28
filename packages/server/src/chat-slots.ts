// How many chats a llama.cpp model answers at once on an NVIDIA card: the router's own slot plan (llmSlotPlan), from
// the card's free memory and the model's KV shape, instead of a fixed count. Lemonade takes at most 8 through its
// parallel_requests option, so a bigger plan reaches llama-server as -np with one shared context pool.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GGUF_HEADER_BYTES, ggufKvShape, llmSlotPlan, type LlmSlotInput } from '@ogai/router';
import { nvidiaMemory } from './machine.js';

/** The context each chat may use: what Lemonade gives a llama.cpp chat model on its own. */
export const CHAT_CONTEXT = 32_768;
/** Chat's share of the card's free memory; the rest stays for image, video and speech on the same card. */
const CHAT_MEMORY_SHARE = 0.5;
/** Chats at once an f16 cache must reach before a q8_0 cache is worth its cost to each chat's speed: the 8 every
 *  chat model ran before slot sizing. */
const F16_SLOT_FLOOR = 8;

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
