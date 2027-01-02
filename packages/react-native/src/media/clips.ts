import {
  clipStarts,
  EngineStepError,
  planClip,
  type ClipPlan,
  type EngineDevice,
  type EngineRanOn
} from '@ogai/router';
import type { Ask, EngineModel, Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { fileOf } from '../facts';
import { files } from '../files';
import type { Kind, Timings } from '../kinds';
import { clipFiles, isEnlarger, type ClipModel } from './clipFiles';
import {
  busy,
  hearing,
  isBusy,
  nativeEngine,
  needEngine,
  say,
  stopped,
  type ClipPreview,
  type ClipStage,
  type NativeClipStatus,
  type NativeSdCpp
} from './native';
import { drawnOn, folderFor, newName, type MediaListeners } from './pictures';

/** A clip is asked for as on a computer (`prompt`, `negative_prompt`, `size`, `frames`, `fps`, `seconds`, `steps`,
 *  `guidance`, `seed`, `image`). planClip in the router reads it. */

export interface VideoResult {
  type: 'video';
  model: string;
  /** Its MP4 file. Yours to move or delete. */
  path: string;
  mime_type: 'video/mp4';
  /** Left out for a clip that was made larger. */
  size?: string;
  frames?: number;
  fps?: number;
  steps?: number;
  seed?: number;
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface ClipListeners extends MediaListeners {
  /** iPhone: the system cut the clip off, and why. It can go on with `params.resume`. */
  onInterrupted?: (reason: string) => void;
}

export interface ClipJob extends Omit<ClipPlan, 'seed'> {
  seed: number;
  path: string;
  /** Go on from the last finished step of the clip that was stopped or cut off. */
  resume: boolean;
  /** Follow the clip that is already being made at this path, after the app's JavaScript started again. */
  rejoin: boolean;
  /** The app keeps a foreground service of its own for a longer job, so this clip needs none (Android). */
  foregroundHeld: boolean;
  skipNpu: boolean;
}

export type Filming = (
  job: ClipJob,
  listeners: ClipListeners,
  stopper: Stopper
) => Promise<{ path: string; device?: EngineDevice }>;
export type Enlarging = (from: string, to: string, scale: number, stopper: Stopper) => Promise<string>;

interface NativeEvent {
  stage?: ClipStage;
  step?: number;
  total?: number;
  backend?: string | null;
  preview?: ClipPreview;
  interruption?: string;
}

/** How often a clip that goes on without us is looked at. */
const LOOK_EVERY_MS = 1000;

/** The engine says 'npu', 'gpu' or 'cpu'. On a Qualcomm GPU it draws through OpenCL. */
const chipFrom =
  ({ here }: Ask, planned: EngineDevice) =>
  (said: string | null | undefined): EngineDevice | undefined => {
    if (said === 'npu') return 'hexagon';
    if (said === 'cpu') return 'cpu';
    if (said !== 'gpu') return undefined;
    if (here.facts.vendor === 'qualcomm') return 'opencl';
    return planned === 'cpu' ? undefined : planned;
  };

/** Loading and decoding count through the same event as the clip's own steps: only those are told as steps. */
function telling(
  job: ClipJob,
  listeners: ClipListeners,
  chip: (said: string | null | undefined) => EngineDevice | undefined
) {
  let last = -1;
  let device: EngineDevice | undefined;
  return {
    device: () => device,
    hear: ({ stage, step = 0, total = 0, backend, preview, interruption }: NativeEvent): void => {
      if (interruption !== undefined) return listeners.onInterrupted?.(interruption);
      const now = chip(backend);
      if (now && now !== device) {
        device = now;
        listeners.onProgress?.({ phase: 'loading', device });
      }
      if (stage === 'conditioning') listeners.onProgress?.({ phase: 'reading' });
      else if (stage === 'generating') {
        if (total !== job.steps || step <= last || step > total) return;
        last = step;
        listeners.onProgress?.({ phase: 'drawing', step, total });
      } else if (stage === 'decoding' || stage === 'encoding') {
        const mine = preview?.path === `${job.path}.preview.png` ? { preview: `file://${preview.path}` } : {};
        listeners.onProgress?.({
          phase: stage === 'encoding' ? 'saving' : 'decoding',
          ...(total > 0 ? { step, total } : {}),
          ...mine
        });
      }
    }
  };
}

const failed = (code: unknown, message: string): Error => {
  if (code === 'VIDEO_CANCELLED') return stopped();
  // The engine moves to another chip by itself. Starting a clip over on the processor could take hours, so that is the
  // person's choice, never ours.
  if (code === 'VIDEO_BACKGROUND_INTERRUPTED') return new OgaiError(message, 503, [], 'interrupted');
  return new OgaiError(message, 500, [], 'clip_failed');
};

const statusOf = async (native: NativeSdCpp | null | undefined, path: string): Promise<NativeClipStatus | null> =>
  (await native?.getVideoStatus?.(path)) ?? null;

async function follow(native: NativeSdCpp, path: string, hear: (event: NativeEvent) => void): Promise<string> {
  for (;;) {
    const status = await statusOf(native, path);
    if (!status) throw new OgaiError('That clip is no longer being made.', 404, [], 'not_running');
    hear(status);
    if (status.phase === 'succeeded') return status.path;
    if (status.phase === 'failed') throw failed(status.code, status.error ?? 'The clip was not made.');
    await new Promise<void>(resolve => setTimeout(resolve, LOOK_EVERY_MS));
  }
}

/** The engine loads a video model for each clip and frees it after, so there is nothing to keep here. */
export const loadSdClips: Loader = (ask, index) => {
  const native = needEngine('OgaiSdCpp');
  const { device: planned } = ask.plan.steps[index];
  const model = ask.model as ClipModel;

  const film: Filming = async (job, listeners, stopper) => {
    if (stopper.requested) throw stopped();
    stopper.onStop(() => void native.cancel());
    const told = telling(job, listeners, chipFrom(ask, planned));
    if (job.rejoin) return { path: await follow(native, job.path, told.hear), ...ranBy(told.device()) };
    const start = job.start ? await photo(job.start) : undefined;
    const { parts } = model;
    try {
      const { path } = await hearing(native, 'OgaiVideoProgress', told.hear, () =>
        native.generate({
          ...parts,
          ...(job.smallDecoder ? {} : { taesd: undefined }),
          weight: model.path,
          prompt: job.prompt,
          negativePrompt: job.negativePrompt,
          width: job.width,
          height: job.height,
          frames: job.frames,
          fps: job.fps,
          steps: job.steps,
          guidance: job.guidance,
          seed: job.seed,
          sampler: job.sampler,
          flowShift: job.flowShift ?? 0,
          outputPath: job.path,
          backend: planned === 'cpu' ? 'cpu' : job.skipNpu ? 'gpu' : 'auto',
          ...(start ? { initImage: start } : {}),
          ...(job.resume ? { resume: true } : {}),
          ...(job.foregroundHeld ? { foregroundHeld: true } : {})
        })
      );
      return { path, ...ranBy(told.device()) };
    } catch (error) {
      if (stopper.requested) throw stopped();
      if (isBusy(error)) throw busy();
      throw failed((error as { code?: unknown }).code, say(error));
    } finally {
      if (start)
        await files()
          .unlink(start)
          .catch(() => {});
    }
  };

  const enlarge: Enlarging = async (from, to, scale, stopper) => {
    if (stopper.requested) throw stopped();
    stopper.onStop(() => void native.cancel());
    try {
      return (await native.upscaleVideo({ inputPath: from, outputPath: to, modelPath: model.path, scale })).path;
    } catch (error) {
      if (stopper.requested) throw stopped();
      if (isBusy(error)) throw busy();
      throw new EngineStepError(say(error));
    }
  };

  const engine: EngineModel = {
    device: planned,
    broken: false,
    about: () => ({ engine_devices: [planned], tools: false }),
    ...(isEnlarger(model.path) ? { enlarge } : { film }),
    release: () => Promise.resolve()
  };
  return Promise.resolve({ engine });
};

const ranBy = (device: EngineDevice | undefined): { device?: EngineDevice } => (device ? { device } : {});

/** The native side reads the picture a clip starts from as a file. */
async function photo(base64: string): Promise<string> {
  const path = `${await folderFor(undefined)}/${newName('img')}`;
  await files().writeFile(path, base64, 'base64');
  return path;
}

const LARGEST_SEED = 2147483647;
const pathOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value.replace(/^file:\/\//, '') : undefined;

const enlargeJob =
  (input: Record<string, unknown>, to: string | undefined, params: Record<string, unknown> | undefined) =>
  (stopper: Stopper): ReturnType<Kind['job']> =>
  async loaded => {
    const { engine, model } = loaded;
    const from = pathOf(input.video);
    if (!engine.enlarge || !from)
      throw new OgaiError('To make a clip larger, send its path in "video" and an upscaling model.', 400);
    const scale = Number(input.scale ?? 2);
    if (!(scale > 1 && scale <= 4)) throw new OgaiError('"scale" is a number above 1, up to 4.', 400);
    const began = Date.now();
    const path = await engine.enlarge(from, to ?? `${await folderFor(params)}/${newName('mp4')}`, scale, stopper);
    return {
      type: 'video',
      model: model.id,
      path,
      mime_type: 'video/mp4',
      timings: { ms: Date.now() - began },
      ran_on: drawnOn(loaded, {})
    };
  };

const videoJob: Kind['job'] = ({ model: asked, input, params }, options, stopper) => {
  const to = pathOf(params?.path);
  if (isEnlarger(asked) || input.video !== undefined) return enlargeJob(input, to, params)(stopper);
  const read = planClip(input, { main: fileOf(asked) });
  if (!read.ok) throw new OgaiError(read.error, 400);
  const plan = read.value;
  if (plan.references.length)
    throw new OgaiError('A phone makes clips from words, or from one picture in "image".', 400);
  if (params?.rejoin === true && !to) throw new OgaiError('Say which clip to follow in params.path.', 400);
  return async loaded => {
    const { engine, model } = loaded;
    if (!engine.film) throw new OgaiError("This model's engine can't make clips.", 501);
    const seed = plan.seed ?? Math.floor(Math.random() * LARGEST_SEED);
    const path = to ?? `${await folderFor(params)}/${newName('mp4')}`;
    const began = Date.now();
    const made = await engine.film(
      {
        ...plan,
        seed,
        path,
        resume: params?.resume === true,
        rejoin: params?.rejoin === true,
        foregroundHeld: params?.foreground_held === true,
        skipNpu: params?.npu === false
      },
      options,
      stopper
    );
    return {
      type: 'video',
      model: model.id,
      path: made.path,
      mime_type: 'video/mp4',
      size: `${plan.width}x${plan.height}`,
      frames: plan.frames,
      fps: plan.fps,
      steps: plan.steps,
      seed,
      timings: { ms: Date.now() - began },
      ran_on: drawnOn(loaded, made)
    };
  };
};

export const videoKind: Kind = { loaders: { 'sd.cpp': loadSdClips }, job: videoJob, files: clipFiles };

/** Whether a video model can start from a picture. */
export { clipStarts };

/** The clip being made at this path, or null: after a reload of the app's JavaScript the engine may still be at it. */
export const clipStatus = async (path: string): Promise<'running' | 'succeeded' | 'failed' | null> =>
  (await statusOf(nativeEngine('OgaiSdCpp'), path))?.phase ?? null;
