import { EngineStepError } from '@ogai/router';
import { drop, type Loader } from '../engine';
import { EngineSaid } from '../errors';
import { nativeEngine, needEngine, stopped, type NativeLocalDream } from './native';
import { common, drawing, engineFor, everyStep, onlyNew, type Drawing } from './pictureEngines';
import type { PictureModel } from './pictureFiles';

/**
 * Local Dream (https://github.com/xororz/local-dream), Android's engine for MNN models on the processor and the GPU,
 * and for models made for Qualcomm's NPU. It is not under this package's MIT licence: see local-dream/NOTICE.md.
 */

/** Models whose picture failed on the GPU since the app opened. They go straight to the next chip. */
const gpuFailed = new Set<string>();

/** True after the phone said a model is still in use, so its memory is not free. */
let stillHeld = false;
const release = async (native: NativeLocalDream): Promise<void> => {
  stillHeld = true;
  stillHeld = (await native.unloadModel()) === false;
};

export const loadLocalDream =
  (backend: 'mnn' | 'qnn'): Loader =>
  async (ask, index) => {
    const native = needEngine('OgaiLocalDream');
    const { device: planned } = ask.plan.steps[index];
    const model = ask.model as PictureModel;
    const gpu = planned !== 'cpu' && planned !== 'hexagon';
    if (gpu && gpuFailed.has(model.path)) throw new EngineStepError('The GPU could not draw with this model earlier.');
    const started = await native.loadModel({ modelPath: model.folder, backend }).catch((error: unknown) => {
      throw new EngineSaid(error);
    });
    stillHeld = false;
    // A model the NPU refuses is started on the processor by the engine itself, which says so.
    const device = backend === 'qnn' && started !== 'qnn' ? 'cpu' : planned;
    const draw: Drawing = async (job, onStep, stopper) => {
      onlyNew(job, model);
      if (stopper.requested) throw stopped();
      try {
        return await drawing(
          native,
          everyStep(onStep),
          stopper,
          () => native.cancelGeneration(),
          () => native.generateImage({ ...common(job), useOpenCL: gpu })
        );
      } catch (error) {
        // An engine that was stopped or failed is not used again: the next picture starts a fresh one.
        engine.broken = true;
        if (gpu && !stopper.requested) gpuFailed.add(model.path);
        throw error;
      }
    };
    const engine = engineFor(device, draw, () => release(native));
    return { engine, ...(device === planned ? {} : { missed: `The model did not load on ${planned}.` }) };
  };

/** Let the picture model go, or ask the phone again when it refused the last time. Says whether the memory is back. */
export async function freePictureMemory(): Promise<boolean> {
  const engine = nativeEngine('OgaiLocalDream');
  await (stillHeld && engine ? release(engine).catch(() => {}) : drop('image'));
  return !stillHeld;
}

/** Whether the GPU has already prepared the MNN model in this folder. The first picture without it takes minutes longer. */
export const pictureGpuReady = async (folder: string): Promise<boolean> =>
  (await nativeEngine('OgaiLocalDream')?.hasOpenCLCache(folder)) !== false;

/** Have the GPU prepare the MNN model in this folder again at its next picture. Says how many files were removed. */
export const preparePictureGpuAgain = async (folder: string): Promise<number> =>
  (await nativeEngine('OgaiLocalDream')?.clearOpenCLCache(folder)) ?? 0;
