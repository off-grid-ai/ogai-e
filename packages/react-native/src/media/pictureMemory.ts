import { dirtyHeadroomMB } from '@ogai/router';
import { Platform } from 'react-native';
import type { ModelHolder } from '../room';
import { applePictureChip } from './chips';

/** What a picture model takes in memory while it draws. */

const MB = 1024 ** 2;

/** A picture model, as an app describes it before it loads. */
export interface PictureModelSize {
  /** Finds the numbers measured for one of our Core ML models. */
  id?: string;
  /** All its files. */
  bytes: number;
  runtime?: 'sd.cpp' | 'mnn' | 'qnn' | 'coreml';
}

export interface PictureMemory {
  needMB: number;
  /** Free memory to leave on top, where a measurement showed it is not the usual amount. */
  reserveMB?: number;
  /** Slower and larger on this phone than the same model in its other build: not one to recommend. */
  slowerBuild: boolean;
}

/** A Core ML model of ours: its Stable Diffusion version, and whether it is the "Low RAM" build. */
const PALETTIZED = /coreml-stable-diffusion-(v1-5|2-1-base)-palettized(_original)?$/;

/** Measured on iPhones while they drew, 29 Dec 2026. */
function measured(id: string | undefined, chip: 'metal' | 'ane'): Omit<PictureMemory, 'slowerBuild'> | undefined {
  const model = PALETTIZED.exec(id ?? '');
  if (!model) return undefined;
  const lowRam = !!model[2];
  if (chip === 'ane') {
    // iPhone SE 3 (4 GB): 1,413 to 1,628 MB, and 2 to 3 times slower than the normal build.
    if (lowRam) return { needMB: 1900 };
    // iPhone SE 3 (4 GB): about 730 MB on the Neural Engine plus 20 to 115 in the app; drew 18 of 18, also with 500 left.
    return { needMB: 1000, reserveMB: 0 };
  }
  // iPhone 16 Pro (8 GB): the app rose to 2,692 MB with SD 2.1 and 2,460 MB with SD 1.5.
  return lowRam ? undefined : { needMB: model[1] === '2-1-base' ? 2950 : 2530 };
}

/**
 * Per byte of file, for a model nobody measured. The GPU keeps its buffers in the phone's memory, and Qualcomm's and
 * MNN's engines reserve theirs up front; the Neural Engine holds the weights outside the app.
 */
const BY_FILE = { usual: 2.5, neuralEngine: 1.8, sdCpp: 1.3, mnnOnGpu: 3 };

/** What this model needs on a phone with this much memory. */
export function pictureMemory({ id, bytes, runtime }: PictureModelSize, totalMB: number): PictureMemory {
  const chip =
    Platform.OS === 'ios'
      ? applePictureChip({ osVersion: String(Platform.Version ?? ''), totalMemoryBytes: totalMB * MB })
      : undefined;
  const slowerBuild = chip === 'ane' && !!PALETTIZED.exec(id ?? '')?.[2];
  const known = chip && measured(id, chip);
  if (known) return { ...known, slowerBuild };
  // These carry their text encoders and VAE in the file and compute in segments: RealVisXL Lightning Q4 (2.67 GB) peaked
  // at 3.33 GB, 1.25 times its file (OnePlus, SM8635, 27 Oct 2026).
  if (runtime === 'sd.cpp') return { needMB: (bytes * BY_FILE.sdCpp) / MB, slowerBuild };
  return { needMB: (bytes * (chip === 'ane' ? BY_FILE.neuralEngine : BY_FILE.usual)) / MB, slowerBuild };
}

/**
 * Whether the GPU has room to draw an MNN picture in what is free now. It took 3,729 MB for 1,255 MB of files (Absolute
 * Reality, 512x512, OnePlus Nord 5, 29 Dec 2026), where the CPU took 3,154: without room the CPU draws, slower.
 */
export function gpuHasRoomToDraw(bytes: number, holder: Pick<ModelHolder, 'totalMB' | 'freeMB'>): boolean {
  const keep = dirtyHeadroomMB(holder.totalMB(), 'balanced', Platform.OS === 'ios' ? 'ios' : 'android');
  return holder.freeMB().kernel - keep >= (bytes * BY_FILE.mnnOnGpu) / MB;
}
