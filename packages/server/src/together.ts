// What planTogether needs to know of this computer and of the models' files.
import fs from 'node:fs';
import os from 'node:os';
import {
  planTogether,
  togetherGpuMemory,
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

/** Plans `models` for the chip they load on first, beside the models that already stay in memory (`others`). */
export async function planHere(
  models: readonly ModelFiles[],
  others: readonly ModelFiles[],
  context: number | undefined,
  chip: string | undefined,
  cardMemory: (chip: string) => Promise<CardMemory | undefined>
): Promise<TogetherPlan> {
  const gpu = chip !== undefined && chip !== 'cpu';
  const card = !gpu || chip === 'metal' ? undefined : chip === 'cuda' ? await nvidiaMemory() : await cardMemory(chip);
  const totalRamGb = os.totalmem() / 2 ** 30;
  const memory = togetherGpuMemory({
    platform: process.platform,
    arch: process.arch,
    gpuPresent: gpu,
    reportedGpuGb: card ? card.totalMB / 1024 : null,
    totalRamGb
  });
  const held = others.reduce((sum, { main, mmproj }) => sum + gigabytes(main) + gigabytes(mmproj), 0);
  const machine: TogetherMachine = {
    ...memory,
    totalRamGb,
    usableCores: usableCores(os.availableParallelism(), coreQuota()),
    ...(memory.gpuMemoryGb === null ? { reservedRamGb: held } : { reservedGpuGb: held })
  };
  return planTogether(machine, models.map(described), context);
}
