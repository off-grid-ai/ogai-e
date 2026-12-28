import { getBackendDevicesInfo, initLlama, type LlamaContext } from '@ogai/llama.rn';
import { EngineStepError, processorShare, type DeviceSteps } from '@ogai/router';
import { engineFallbackSentence, landedDevice, LLAMA_DEVICE_ROWS, llamaLoadFor } from './chips';
import type { ResolvedModel } from './models';
import type { Phone } from './phone';

export type LlamaDevice = keyof typeof LLAMA_DEVICE_ROWS;
type Role = 'chat' | 'embed';

interface Loaded {
  key: string;
  context: LlamaContext;
  /** The chip it really sits on, which can differ from the one asked for. */
  device: LlamaDevice;
  /** Why it is not on the chip asked for, when it is not. */
  moved?: string;
  vision: boolean;
}

/** One loaded model per role. Phones have little memory, so a new model replaces the old one. */
const loaded: Partial<Record<Role, Loaded>> = {};
const loading: Partial<Record<Role, Promise<Loaded>>> = {};

const keyOf = (model: ResolvedModel, asked: LlamaDevice) => `${model.path}|${model.mmprojPath ?? ''}|${asked}`;

async function load(phone: Phone, role: Role, model: ResolvedModel, asked: LlamaDevice): Promise<Loaded> {
  const key = keyOf(model, asked);
  const held = loaded[role];
  if (held?.key === key) return held;
  if (held) {
    delete loaded[role];
    await held.context.release().catch(() => {});
  }
  const os = phone.facts.os;
  const row = LLAMA_DEVICE_ROWS[asked];
  const place = llamaLoadFor(os, asked, phone.gpuDevice);
  let context: LlamaContext;
  try {
    context = await initLlama({
      model: model.path,
      n_ctx: model.ctx,
      n_batch: row.batch,
      n_ubatch: row.batch,
      flash_attn_type: row.flashAttn ? 'on' : 'off',
      ...(row.quantizedKv && role === 'chat' ? { cache_type_k: 'q8_0', cache_type_v: 'q8_0' } : {}),
      ...(role === 'embed' ? { embedding: true, pooling_type: model.pooling ?? 'mean' } : {}),
      ...place
    });
  } catch (error) {
    throw new EngineStepError(
      `llama.cpp did not load on ${asked}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const device = landedDevice(os, context);
  let vision = false;
  if (model.mmprojPath) {
    vision = await context
      .initMultimodal({ path: model.mmprojPath, use_gpu: device !== 'cpu' && device !== 'hexagon' })
      .catch(() => false);
  }
  const moved =
    device === asked
      ? undefined
      : engineFallbackSentence(context.reasonNoGPU) || `The model loaded, but not on ${asked}.`;
  const entry: Loaded = { key, context, device, vision, ...(moved ? { moved } : {}) };
  loaded[role] = entry;
  return entry;
}

/** Load once even when two runs ask at the same time. */
async function loadOnce(phone: Phone, role: Role, model: ResolvedModel, asked: LlamaDevice): Promise<Loaded> {
  const busy = loading[role];
  if (busy) await busy.catch(() => {});
  const next = load(phone, role, model, asked);
  loading[role] = next;
  try {
    return await next;
  } finally {
    if (loading[role] === next) delete loading[role];
  }
}

/**
 * Load the model on the chip the router planned. If it landed somewhere else (an NPU session that did not open, a GPU
 * the engine refused for this model), the step fails before any output, so the router moves to its next step and
 * writes down why. The next step on the CPU reuses nothing and loads clean.
 */
export async function onDevice(phone: Phone, role: Role, model: ResolvedModel, asked: LlamaDevice): Promise<Loaded> {
  const entry = await loadOnce(phone, role, model, asked);
  if (entry.device !== asked) {
    delete loaded[role];
    await entry.context.release().catch(() => {});
    throw new EngineStepError(entry.moved ?? `The model did not load on ${asked}.`);
  }
  return entry;
}

async function steps(): Promise<DeviceSteps[]> {
  try {
    return (await getBackendDevicesInfo()).map(d => ({
      deviceName: d.deviceName,
      type: d.type,
      ...(d.ops !== undefined ? { ops: d.ops } : {})
    }));
  } catch {
    return [];
  }
}

/** Run fn and report what part of its heavy steps the processor did (a GPU or NPU hands it what it cannot build). */
export async function measured<T>(fn: () => Promise<T>): Promise<{ value: T; processorShare?: number; ms: number }> {
  const before = await steps();
  const start = Date.now();
  const value = await fn();
  const ms = Date.now() - start;
  const share = processorShare(before, await steps());
  return { value, ms, ...(share !== undefined ? { processorShare: share } : {}) };
}

/** Release every loaded model, to give the memory back. */
export async function releaseAll(): Promise<void> {
  for (const role of ['chat', 'embed'] as const) {
    const held = loaded[role];
    delete loaded[role];
    if (held) await held.context.release().catch(() => {});
  }
}
