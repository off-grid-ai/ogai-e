import { NativeModules, Platform } from 'react-native';
import type { EngineType } from '@ogai/router';

/**
 * The memory models can have, and what each one in memory really took. The one owner of both: every load and every
 * unload is measured here, whatever its kind and engine, and every check reads from here.
 *
 * Measured on an iPhone only. iOS says what this app may still take, so a model shows in it. Android has one figure for
 * the whole phone, which every other app moves: there the sizes stay estimates.
 */

export interface Memory {
  /** What this app may still take. */
  available: number;
  /** Pages the whole phone can hand out, when it says (iPhone). */
  onPhone?: number;
  total: number;
}
interface Reading {
  availableBytes: number;
  phoneAvailableBytes?: number;
  totalBytes: number;
}
type OgaiMemoryModule = { memory?: () => Promise<Reading> };

interface Account {
  /** What the app could have before the load. */
  start: number;
  /** How much less it could have after. What was held back then is in it, as `reused`: the new model uses that first. */
  took: number;
  reused: number;
}
const accounts = new Map<EngineType, Account>();

/**
 * What a model that is gone took and iOS still counts as used, and what iOS gave the app at that moment. Apple's
 * allocator keeps freed memory: 1.2 GB after Qwen 3.5 0.8B in LiteRT, with 7 MB of it in use. iOS takes it back before
 * it says an app is over its limit (xnu task_footprint_exceeded), so a clip that was refused for it then ran (iPhone 17
 * Pro Max, 2 Jan 2027). It raises the app's own limit only: short of pages on the whole phone, iOS still ends the app.
 */
let heldBack: { bytes: number; at: number } | undefined;

/** What the phone says, or undefined where nothing does: an app built without this package's native half. */
async function read(): Promise<Reading | undefined> {
  const native = NativeModules.OgaiDevice as OgaiMemoryModule | undefined;
  const said = await native?.memory?.().catch(() => undefined);
  // The iPhone simulator says 0, which is no answer.
  if (!said?.availableBytes) return undefined;
  // What came back by itself is in the reading now, so it is not held back any more.
  if (heldBack && said.availableBytes > heldBack.at)
    heldBack = {
      bytes: Math.max(0, heldBack.bytes - (said.availableBytes - heldBack.at)),
      at: said.availableBytes
    };
  return said;
}

/** Memory right now, or undefined where nothing says. */
export async function memoryNow(): Promise<Memory | undefined> {
  const said = await read();
  if (!said) return undefined;
  const { availableBytes, phoneAvailableBytes: onPhone, totalBytes: total } = said;
  const available = availableBytes + (heldBack?.bytes ?? 0);
  return onPhone ? { available: Math.min(available, onPhone), onPhone, total } : { available, total };
}

/** A clip loads each stage while it runs, so its load shows nothing, and it leaves what was held back for the next one. */
const isMeasured = (type: EngineType): boolean => Platform.OS === 'ios' && type !== 'video';

/** Loads a model and keeps what it took. */
export async function measureLoad<T>(type: EngineType, load: () => Promise<T>): Promise<T> {
  accounts.delete(type);
  const before = isMeasured(type) ? await read() : undefined;
  const reused = heldBack?.bytes ?? 0;
  const loaded = await load();
  const after = before && (await read());
  if (before && after) {
    const start = before.availableBytes + reused;
    accounts.set(type, { start, took: Math.max(0, start - after.availableBytes), reused });
    heldBack = undefined;
  }
  return loaded;
}

/**
 * Lets a model go and keeps what iOS does not hand back. Only for an engine known to have freed it (`keepsFreed`): from
 * any other, what stays away may still be in use. Rejects when the model did not go, and then nothing counts as free.
 */
export async function measureRelease(
  type: EngineType,
  keepsFreed: boolean,
  release: () => Promise<void>
): Promise<void> {
  const account = accounts.get(type);
  const before = account && (await read());
  await release();
  accounts.delete(type);
  const older = heldBack;
  const after = before && (await read());
  if (!account || !before || !after) return;
  const back = Math.max(0, after.availableBytes - before.availableBytes);
  const kept = Math.max(0, account.took - back);
  const known = keepsFreed ? kept : Math.min(kept, account.reused);
  const mine = Math.min(known, Math.max(0, account.start - after.availableBytes));
  // What this model gave back is its own. Only what came on top of that was held back before.
  const others = older ? Math.max(0, older.bytes - Math.max(0, back - account.took)) : 0;
  heldBack = { bytes: mine + others, at: after.availableBytes };
}

/** What the model of this kind in memory was measured to take, in bytes. Undefined when it was not measured. */
export const tookOf = (type: EngineType): number | undefined => accounts.get(type)?.took;
