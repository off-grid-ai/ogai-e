import { Platform } from 'react-native';
import { type EngineDevice, type PicturePlan } from '@ogai/router';
import type { Ask, EngineModel, Loader, Stopper } from '../engine';
import { EngineSaid, OgaiError } from '../errors';
import { Leaves } from '../leaves';
import { busy, hearing, isBusy, needEngine, stopped, type Emits, type NativeDrawn, type NativeSdCpp } from './native';
import { nameOf, type PictureModel } from './pictureFiles';

/** One picture to make: the plan, its own seed, and the file it goes to. */
export interface PictureJob extends Omit<PicturePlan, 'seed' | 'count'> {
  seed: number;
  path: string;
  /** Steps between two previews; 0 for none. */
  previewEvery: number;
}

export interface PictureStep {
  step: number;
  total: number;
  /** A picture file of how it looks so far. */
  preview?: string;
}

export type Drawing = (job: PictureJob, onStep: (step: PictureStep) => void, stopper: Stopper) => Promise<NativeDrawn>;

interface NativeStep {
  step?: number;
  totalSteps?: number;
  previewPath?: string;
}

const THREADS = 4;
const modelOf = (ask: Ask): PictureModel => ask.model as PictureModel;

/** What every picture engine takes, under the names the native side reads. */
export const common = (job: PictureJob) => ({
  prompt: job.prompt,
  negativePrompt: job.negativePrompt,
  steps: job.steps,
  guidanceScale: job.guidance,
  seed: job.seed,
  width: job.width,
  height: job.height,
  previewInterval: job.previewEvery,
  outputPath: job.path
});

/** The engine also counts its loading and decoding through the same event: only the picture's own steps are told. */
const onlySteps = (total: number, onStep: (step: PictureStep) => void) => {
  let last = -1;
  return ({ step, totalSteps, previewPath }: NativeStep): void => {
    if (step === undefined || totalSteps !== total || step > total) return;
    if (step > last) onStep({ step, total });
    last = Math.max(last, step);
    if (previewPath) onStep({ step, total, preview: previewPath });
  };
};

/** Core ML counts only the picture's steps, and its scheduler may add one to those asked for. */
const itsOwnSteps =
  (onStep: (step: PictureStep) => void) =>
  ({ step, totalSteps }: NativeStep): void => {
    if (step !== undefined && totalSteps) onStep({ step: Math.min(step, totalSteps), total: totalSteps });
  };

/** An engine that counts only the picture's own steps. */
export const everyStep =
  (onStep: (step: PictureStep) => void) =>
  ({ step, totalSteps, previewPath }: NativeStep): void => {
    if (step === undefined || !totalSteps) return;
    onStep({ step, total: totalSteps, ...(previewPath ? { preview: previewPath } : {}) });
  };

/**
 * One piece of a picture engine's work, and its failure in words. iOS gives an app no graphics chip off screen, and each
 * engine fails there in its own way. So whatever fails on an iPhone after the person left was cut off, not wrong: no
 * other chip is tried, and the app asks again on return. Work that is broken fails again then, and says so.
 */
async function onScreen<T>(work: () => Promise<T>): Promise<T> {
  const leaves = Platform.OS === 'ios' ? new Leaves() : undefined;
  try {
    return await work();
  } catch (error) {
    if (isBusy(error)) throw busy();
    if (leaves?.happened || (error as { code?: unknown } | null)?.code === 'IMAGE_BACKGROUND_INTERRUPTED')
      throw new OgaiError('The picture stopped when the app went into the background.', 503, [], 'interrupted');
    throw new EngineSaid(error);
  } finally {
    leaves?.forget();
  }
}

/** Run one native drawing: heard while it draws, stopped when asked, and its failure in words. */
export async function drawing(
  native: Emits,
  hear: (step: NativeStep) => void,
  stopper: Stopper,
  stop: () => unknown,
  draw: () => Promise<NativeDrawn>
): Promise<NativeDrawn> {
  if (stopper.requested) throw stopped();
  stopper.onStop(() => void stop());
  try {
    const drawn = await onScreen(() => hearing(native, 'OgaiPictureProgress', hear, draw));
    if (stopper.requested) throw stopped();
    return drawn;
  } catch (error) {
    if (stopper.requested) throw stopped();
    throw error;
  }
}

export const onlyNew = (job: PictureJob, model: PictureModel): void => {
  if (job.start || job.references.length || job.loras.length)
    throw new OgaiError(
      `${nameOf(model.folder)} makes new pictures from words only. A stable-diffusion.cpp model takes a picture to start from and LoRAs.`,
      400
    );
};

export const loadSdPictures: Loader = async (ask, index) => {
  const native: NativeSdCpp = needEngine('OgaiSdCpp');
  const { device: planned } = ask.plan.steps[index];
  const model = modelOf(ask);
  await onScreen(() =>
    native.loadImageModel({
      modelPath: model.folder,
      weight: model.path,
      vae: model.vae ?? '',
      llm: model.llm ?? '',
      family: model.family,
      threads: ask.settings.threads ?? THREADS,
      cpuOnly: planned === 'cpu'
    })
  );
  const draw: Drawing = async (job, onStep, stopper) => {
    const { width, height } = job;
    if ([width, height].some(side => side % 16 || side < 64 || side > 2048))
      throw new OgaiError('Each side of a picture is a multiple of 16, from 64 to 2048.', 400);
    return drawing(
      native,
      onlySteps(job.steps, onStep),
      stopper,
      () => native.cancel(),
      () =>
        native.generateImage({
          ...common(job),
          id: nameOf(job.path),
          sampler: job.sampler,
          scheduler: job.scheduler ?? '',
          loras: job.loras,
          references: job.references,
          ...(job.start ? { startImage: job.start.image, strength: job.start.strength } : {})
        })
    ).catch((error: unknown) => {
      // Cut off in the middle of a step, the graphics chip may refuse this model's next work: it is loaded afresh.
      if (error instanceof OgaiError && error.code === 'interrupted') engine.broken = true;
      throw error;
    });
  };
  const engine = engineFor(planned, draw, () => native.unloadImageModel());
  return { engine };
};

export const loadCoreMl: Loader = async (ask, index) => {
  const native = needEngine('OgaiCoreMl');
  const { device } = ask.plan.steps[index];
  const model = modelOf(ask);
  const { attention } = ask.settings;
  await onScreen(() =>
    native.loadModel({
      modelPath: model.folder,
      preferGpu: device === 'metal',
      ...(attention ? { attentionVariant: attention } : {})
    })
  );
  const draw: Drawing = async (job, onStep, stopper) => {
    onlyNew(job, model);
    try {
      const drawn = await drawing(
        native,
        itsOwnSteps(onStep),
        stopper,
        () => native.cancelGeneration(),
        () => native.generateImage(common(job))
      );
      // Core ML never says which chip it used, only which it was asked for (`planned`).
      return { ...drawn, device: 'unknown' };
    } finally {
      // It gives its memory back after each picture, so the next one loads it again.
      engine.broken = !(await native.isModelLoaded().catch(() => false));
    }
  };
  const engine = engineFor(device, draw, () => native.unloadModel());
  return { engine };
};

export const engineFor = (device: EngineDevice, draw: Drawing, unload: () => Promise<unknown>): EngineModel => ({
  device,
  broken: false,
  about: () => ({ engine_devices: [device], tools: false }),
  draw,
  release: async () => {
    await unload();
  }
});
