import { EngineStepError, type EngineDevice } from '@ogai/router';
import type { Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { say, stopped, type NativeDrawn } from './native';
import { engineFor, onlyNew, type Drawing, type PictureJob, type PictureStep } from './pictureEngines';
import type { PictureModel } from './pictureFiles';

/**
 * A picture engine an app brings itself. This package has none for MNN models and for models made for Qualcomm's NPU;
 * an app that has one adds it here, and run() then plans, falls back, stops and reports for it as for its own.
 */
export interface AppPictureEngine {
  /** Put the model in memory for one chip. Say so when it ended up on another one. Reject when it can't. */
  load(model: { path: string; folder: string }, device: EngineDevice): Promise<{ device: EngineDevice }>;
  /** Draw one picture into `job.path`. Reject when it fails, or after `stop`. */
  draw(job: PictureJob, device: EngineDevice, onStep: (step: PictureStep) => void): Promise<Omit<NativeDrawn, 'seed'>>;
  /** End the drawing at once. */
  stop(): unknown;
  /** Give the memory back. */
  release(): Promise<unknown>;
}

export type AppPictureRuntime = 'mnn' | 'qnn';
const engines = new Map<AppPictureRuntime, AppPictureEngine>();

/** Add the app's own engine for MNN models or for models made for Qualcomm's NPU. */
export const addPictureEngine = (runtime: AppPictureRuntime, engine: AppPictureEngine): void => {
  engines.set(runtime, engine);
};

/** Models whose picture failed on the GPU since the app opened. They go straight to the next chip. */
const gpuFailed = new Set<string>();

const drawIn = async (stopper: Stopper, draw: () => Promise<NativeDrawn>): Promise<NativeDrawn> => {
  try {
    const drawn = await draw();
    if (stopper.requested) throw stopped();
    return drawn;
  } catch (error) {
    if (stopper.requested) throw stopped();
    throw new EngineStepError(say(error));
  }
};

export const loadAppPictures =
  (runtime: AppPictureRuntime): Loader =>
  async (ask, index) => {
    const app = engines.get(runtime);
    if (!app)
      throw new OgaiError(
        `This package has no engine for ${runtime === 'qnn' ? "models made for Qualcomm's NPU" : 'MNN models'}. An app can add its own with addPictureEngine().`,
        501,
        [],
        'engine_missing'
      );
    const { device: planned } = ask.plan.steps[index];
    const model = ask.model as PictureModel;
    const gpu = planned !== 'cpu' && planned !== 'hexagon';
    if (gpu && gpuFailed.has(model.path)) throw new EngineStepError('The GPU could not draw with this model earlier.');
    const { device } = await app.load({ path: model.path, folder: model.folder }, planned).catch((error: unknown) => {
      throw new EngineStepError(say(error));
    });
    const draw: Drawing = async (job, onStep, stopper) => {
      onlyNew(job, model);
      if (stopper.requested) throw stopped();
      stopper.onStop(() => void app.stop());
      try {
        return await drawIn(stopper, async () => ({ seed: job.seed, ...(await app.draw(job, device, onStep)) }));
      } catch (error) {
        // An engine that was stopped or failed is not used again: the next picture starts a fresh one.
        engine.broken = true;
        if (gpu && !stopper.requested) gpuFailed.add(model.path);
        throw error;
      }
    };
    const engine = engineFor(device, draw, () => app.release());
    return { engine, ...(device === planned ? {} : { missed: `The model did not load on ${planned}.` }) };
  };
