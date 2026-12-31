// What planTogether needs to know of this computer and of the models' files.
import fs from 'node:fs';
import os from 'node:os';
import {
  fitsGpu,
  planTogether,
  togetherGpuMemory,
  type LoadSettings,
  type TogetherMachine,
  type TogetherModel,
  type TogetherPlan
} from '@ogai/router';
import { shapeOf } from './chat-slots.js';
import { coreQuota, nvidiaMemory, usableCores, type CardMemory } from './machine.js';

/** A model's own files on this disk. */
export interface ModelFiles {
  id: string;
  main: string;
  mmproj?: string;
}

const gigabytes = (file: string | undefined): number =>
  file ? (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) / 2 ** 30 : 0;

function described({ id, main, mmproj }: ModelFiles): TogetherModel {
  const shape = shapeOf(main);
  return {
    id,
    weightsGb: gigabytes(main),
    mmprojGb: gigabytes(mmproj),
    isMoe: shape?.experts !== undefined,
    layers: shape?.blocks ?? 0,
    kvShape: shape
  };
}

type AskCard = (chip: string) => Promise<CardMemory | undefined>;

/** The memory this chip has for models, and whether the processor shares it. */
async function gpuMemory(chip: string | undefined, cardMemory: AskCard): Promise<ReturnType<typeof togetherGpuMemory>> {
  const gpu = chip !== undefined && chip !== 'cpu';
  const card = !gpu || chip === 'metal' ? undefined : chip === 'cuda' ? await nvidiaMemory() : await cardMemory(chip);
  return togetherGpuMemory({
    platform: process.platform,
    arch: process.arch,
    gpuPresent: gpu,
    reportedGpuGb: card ? card.totalMB / 1024 : null,
    totalRamGb: os.totalmem() / 2 ** 30
  });
}

/** Whether llama.cpp will leave experts of this model to the processor: it has some, and is too big for the chip. False
 *  when the chip's memory is not known. */
export async function expertsSpill(
  files: ModelFiles,
  { context = 0, kv_cache = 'f16' }: Pick<LoadSettings, 'context' | 'kv_cache'>,
  chip: string | undefined,
  cardMemory: AskCard
): Promise<boolean> {
  const model = described(files);
  if (!model.isMoe) return false;
  const { gpuMemoryGb } = await gpuMemory(chip, cardMemory);
  const kv = typeof kv_cache === 'string' ? kv_cache : kv_cache.k;
  return gpuMemoryGb !== null && !fitsGpu(model, context, kv, gpuMemoryGb);
}

/** Plans `models` for the chip they load on first, beside the models that already stay in memory (`others`). */
export async function planHere(
  models: readonly ModelFiles[],
  others: readonly ModelFiles[],
  context: number | undefined,
  chip: string | undefined,
  cardMemory: AskCard
): Promise<TogetherPlan> {
  const memory = await gpuMemory(chip, cardMemory);
  const totalRamGb = os.totalmem() / 2 ** 30;
  const held = others.reduce((sum, { main, mmproj }) => sum + gigabytes(main) + gigabytes(mmproj), 0);
  const machine: TogetherMachine = {
    ...memory,
    totalRamGb,
    usableCores: usableCores(os.availableParallelism(), coreQuota()),
    ...(memory.gpuMemoryGb === null ? { reservedRamGb: held } : { reservedGpuGb: held })
  };
  return planTogether(machine, models.map(described), context);
}
