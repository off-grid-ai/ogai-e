import { pictureFamily, type PictureFamily } from '@ogai/router';
import { OgaiError } from '../errors';
import { files } from '../files';
import { ensureModel, type ResolvedModel } from '../models';
import { PICTURE_NETWORK, type PictureFolderKind } from './pictureParts';

/** A picture model on disk. `path` is its main file; the others lie in the same folder. */
export interface PictureModel extends ResolvedModel {
  folder: string;
  family: PictureFamily;
  vae?: string;
  llm?: string;
}

/** The files each transformer needs beside it, by name. A checkpoint is complete on its own. */
const BESIDE: Readonly<Record<Exclude<PictureFamily, 'checkpoint'>, { vae: RegExp; llm: RegExp }>> = {
  'qwen-image-2.1': { vae: /^qwen_image_2\.1_vae.*\.(?:safetensors|sft)$/i, llm: /^qwen3vl-8b-instruct-.*\.gguf$/i },
  'z-image': { vae: /^ae\.(?:safetensors|sft)$|^ae.*\.gguf$/i, llm: /^qwen3-4b-instruct.*\.gguf$/i },
  // Qwen3-4B itself, never the Instruct-2507 build Z-Image reads with.
  'flux2-klein': { vae: /^flux2[-_]vae\.(?:safetensors|sft)$/i, llm: /^qwen3-4b-(?!instruct).*\.gguf$/i },
  'flux3-klein': { vae: /^flux2[-_]vae\.(?:safetensors|sft)$/i, llm: /^qwen3vl-4b-instruct-.*\.gguf$/i }
};

export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export const pictureFiles: typeof ensureModel = async (model, options) => {
  const found = await ensureModel(model, options);
  const folder = folderOf(found.path);
  const family = /\.(?:gguf|safetensors|ckpt)$/i.test(found.path) ? pictureFamily(found.path) : 'checkpoint';
  const base = { ...found, folder, family };
  if (family === 'checkpoint') return base satisfies PictureModel;
  const names = (await files().readDir(folder)).map(({ name }) => name);
  const beside = (part: 'vae' | 'llm', what: string): string => {
    const name = names.find(there => BESIDE[family][part].test(there));
    if (name) return `${folder}/${name}`;
    throw new OgaiError(`${nameOf(found.path)} needs its ${what} in the same folder.`, 400, [], 'model_incomplete');
  };
  return { ...base, vae: beside('vae', 'VAE'), llm: beside('llm', 'text encoder') } satisfies PictureModel;
};

/** Folders below a model's own that its files may sit in: some come as Name/output_512/qnn_models_8gen2. */
const DEEPEST = 4;
type Main = (name: string) => boolean;
const isWeights: Main = name =>
  /\.(?:gguf|safetensors)$/i.test(name) &&
  !Object.values(BESIDE).some(({ vae, llm }) => vae.test(name) || llm.test(name)) &&
  !/mmproj|lora/i.test(name);
const MAIN: Readonly<Record<PictureFolderKind | 'coreml' | 'sd', Main>> = {
  qnn: name => name === PICTURE_NETWORK.qnn,
  mnn: name => name === PICTURE_NETWORK.mnn,
  coreml: name => /^Unet(?:Chunk1)?\.mlmodelc$/.test(name),
  sd: isWeights
};

/**
 * The main file of a picture model that is a folder, to hand to `run()` as `model`: `unet.bin` for a Snapdragon's NPU,
 * `unet.mnn`, `Unet.mlmodelc` on iPhone, or the weights of a stable-diffusion.cpp model. Undefined when none is there.
 * `kind` looks for one of them only.
 */
export async function pictureModelIn(
  folder: string,
  kind?: keyof typeof MAIN,
  depth = DEEPEST
): Promise<string | undefined> {
  const inside = await files()
    .readDir(folder)
    .catch(() => []);
  for (const main of kind ? [MAIN[kind]] : Object.values(MAIN)) {
    const found = inside.find(({ name }) => main(name));
    if (found) return found.path;
  }
  if (depth === 0) return undefined;
  for (const entry of inside) {
    const found = entry.isFile() ? undefined : await pictureModelIn(entry.path, kind, depth - 1);
    if (found) return found;
  }
  return undefined;
}
