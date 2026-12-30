import { planPicture, type EngineRanOn, type MediaProgress } from '@ogai/router';
import type { Loaded } from '../engine';
import { OgaiError } from '../errors';
import { files } from '../files';
import type { Kind, Timings } from '../kinds';
import { ranOn } from '../ranOn';
import type { NativeDrawn } from './native';
import { loadAppPictures } from './appEngines';
import { loadCoreMl, loadSdPictures } from './pictureEngines';
import { nameOf, pictureFiles, type PictureModel } from './pictureFiles';

/** A picture is asked for as on a computer (`prompt`, `negative_prompt`, `size`, `steps`, `guidance`, `seed`, `n`,
 *  `sampler`, `scheduler`, `loras`, `input_references`, `strength`). planPicture in the router reads it. */

export interface Picture {
  /** Its PNG file. Yours to move or delete. */
  path: string;
  mime_type: 'image/png';
  seed: number;
  width: number;
  height: number;
  /** The file's bytes, when `response_format` is 'b64_json'. */
  b64_json?: string;
}

export interface ImageResult {
  type: 'image';
  model: string;
  size: string;
  steps: number;
  guidance: number;
  data: Picture[];
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface MediaListeners {
  /** A picture or a clip as it is made. `preview` is the address of a picture file here. */
  onProgress?: (progress: MediaProgress) => void;
}

const LARGEST_SEED = 2147483647;
let made = 0;

/** Where it ran, when the engine moved to another chip while it drew. */
export function drawnOn(loaded: Loaded, { device }: Pick<NativeDrawn, 'device'>): EngineRanOn {
  const ran = ranOn(loaded, undefined);
  if (!device || device === ran.device) return ran;
  // The GPU or NPU it chose is its own business. Ending up on the processor is worth a word.
  if (device !== 'cpu') return { ...ran, device };
  const moved = { runtime: ran.runtime, device: ran.device, reason: `The engine moved it to the processor.` };
  return { ...ran, device, fallback_from: [...ran.fallback_from, moved] as EngineRanOn['fallback_from'] };
}

/** A folder to write to: the one asked for, or one of our own that the phone may empty. */
export async function folderFor(params: Record<string, unknown> | undefined): Promise<string> {
  const asked = typeof params?.folder === 'string' ? params.folder.replace(/^file:\/\//, '') : undefined;
  const folder = asked ?? `${files().CachesDirectoryPath}/ogai-media`;
  await files().mkdir(folder);
  return folder;
}
export function newName(extension: string): string {
  made += 1;
  return `${Date.now()}-${made}.${extension}`;
}

/** What the family's rules read a model's name from. MNN, Qualcomm and Core ML models are known by their folder. */
const namedBy = ({ path, folder }: Pick<PictureModel, 'path' | 'folder'>): string =>
  /\.(?:gguf|safetensors|ckpt)$/i.test(path) ? path : nameOf(folder);

const imageJob: Kind['job'] = ({ input, params }, options, stopper) => {
  const read = planPicture(input, '');
  // A picture to start from depends on the model; everything else that is wrong is said before one loads.
  if (!read.ok && !(input.input_references ?? input.image ?? input.init_image)) throw new OgaiError(read.error, 400);
  return async loaded => {
    const { engine, model } = loaded;
    if (!engine.draw) throw new OgaiError("This model's engine can't make pictures.", 501);
    const planned = planPicture(input, namedBy(model as PictureModel));
    if (!planned.ok) throw new OgaiError(planned.error, 400);
    const { count, seed: asked, ...plan } = planned.value;
    const first = asked ?? Math.floor(Math.random() * LARGEST_SEED);
    const folder = await folderFor(params);
    const previewEvery = typeof params?.preview_every === 'number' ? params.preview_every : 2;
    const from = Date.now();
    const data: Picture[] = [];
    let last: NativeDrawn | undefined;
    options.onProgress?.({ phase: 'reading' });
    for (let index = 0; index < count; index += 1) {
      if (index && stopper.requested) break;
      const seed = (first + index) % LARGEST_SEED;
      const path = `${folder}/${newName('png')}`;
      try {
        last = await engine.draw(
          { ...plan, seed, path, previewEvery },
          ({ step, total, preview }) =>
            options.onProgress?.({
              phase: 'drawing',
              step,
              total,
              ...(preview ? { preview: `file://${preview}` } : {})
            }),
          stopper
        );
      } catch (error) {
        // Nothing half-made or no longer wanted stays on the phone.
        await files()
          .unlink(path)
          .catch(() => {});
        // Pictures finished before Stop are kept.
        if (data.length && stopper.requested) break;
        throw error;
      }
      data.push({
        path: last.imagePath,
        mime_type: 'image/png',
        seed,
        width: last.width,
        height: last.height,
        ...(input.response_format === 'b64_json' ? { b64_json: await files().readFile(last.imagePath, 'base64') } : {})
      });
    }
    return {
      type: 'image',
      model: model.id,
      size: `${plan.width}x${plan.height}`,
      steps: plan.steps,
      guidance: plan.guidance,
      data,
      timings: { ms: Date.now() - from },
      ran_on: drawnOn(loaded, last ?? {})
    };
  };
};

export const imageKind: Kind = {
  loaders: { 'sd.cpp': loadSdPictures, mnn: loadAppPictures('mnn'), qnn: loadAppPictures('qnn'), coreml: loadCoreMl },
  job: imageJob,
  files: pictureFiles
};
