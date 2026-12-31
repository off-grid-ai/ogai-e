import { fileOf } from '../facts';
import { OgaiError } from '../errors';
import { files } from '../files';
import { ensureModel, type ResolvedModel } from '../models';
import { folderOf } from './pictureFiles';

/** The files a video model needs beside its weights, under the names the native side takes. */
export interface ClipParts {
  vae: string;
  encoder?: string;
  llm?: string;
  embeddings?: string;
  audioVae?: string;
  /** The small decoder, when it is there: seconds instead of minutes to turn a clip into pixels. */
  taesd?: string;
}

export interface ClipModel extends ResolvedModel {
  parts?: ClipParts;
}

interface Needs {
  name: RegExp;
  /** Each part's file, by name. With several, the first one that is there. */
  parts: Readonly<Partial<Record<keyof ClipParts, readonly string[]>>>;
}

const WAN_VAE = 'wan_2.1_vae.safetensors';
/** The second is smaller, draws as well, and lets a 12 GB phone hold both models. */
const WAN_ENCODER = ['umt5-xxl-encoder-Q4_K_M.gguf', 'umt5-xxl-encoder-Q3_K_S.gguf'];

const MODELS: readonly Needs[] = [
  { name: /^wan2[._-]?1/i, parts: { vae: [WAN_VAE], encoder: WAN_ENCODER, taesd: ['taew2_1.safetensors'] } },
  {
    name: /^wan2[._-]?2.*ti2v/i,
    parts: { vae: ['wan2.2_vae.safetensors'], encoder: WAN_ENCODER, taesd: ['taew2_2.safetensors'] }
  },
  {
    name: /^ltx[._-]2[._-]3/i,
    parts: {
      vae: ['ltx-2.3-22b-dev_video_vae.safetensors'],
      llm: ['gemma-3-12b-it-Q4_K_M.gguf'],
      embeddings: ['ltx-2.3-22b-dev_embeddings_connectors.safetensors'],
      audioVae: ['ltx-2.3-22b-dev_audio_vae.safetensors']
    }
  },
  {
    name: /^ltx[._-]2[._-]5/i,
    parts: {
      vae: ['ltx-2.5-video-vae-conv-bf16.safetensors'],
      llm: ['gemma4-12b-with-proj-ltx-2.5-bf16.safetensors'],
      audioVae: ['ltx-2.5-audio-vae-bf16.safetensors']
    }
  },
  {
    name: /^hunyuanvideo1[._]5/i,
    parts: {
      vae: ['hunyuanvideo15_vae_fp16.safetensors'],
      llm: ['Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf'],
      encoder: ['byt5_small_glyphxl_fp16.safetensors']
    }
  },
  // LingBot shares Wan 2.1's VAE, and with it the small decoder.
  {
    name: /^lingbot[._-]video/i,
    parts: { vae: [WAN_VAE], llm: ['Qwen3VL-4B-Instruct-Q4_K_M.gguf'], taesd: ['taew2_1.safetensors'] }
  }
];

/** Models that make a clip larger instead of making one. They are a single file. */
export const isEnlarger = (path: string): boolean => /esrgan|upscal/i.test(fileOf(path));

export const clipFiles: typeof ensureModel = async (model, options) => {
  const found: ClipModel = await ensureModel(model, options);
  if (isEnlarger(found.path)) return found;
  const needs = MODELS.find(({ name }) => name.test(fileOf(found.path)));
  if (!needs) throw new OgaiError(`${fileOf(found.path)} is not a video model this package knows.`, 400);
  const folder = folderOf(found.path);
  const there = new Set((await files().readDir(folder)).map(({ name }) => name));
  const parts: Partial<ClipParts> = {};
  for (const [part, names] of Object.entries(needs.parts) as [keyof ClipParts, readonly string[]][]) {
    const name = names.find(candidate => there.has(candidate));
    if (name) parts[part] = `${folder}/${name}`;
    else if (part !== 'taesd')
      throw new OgaiError(
        `${fileOf(found.path)} needs ${names.join(' or ')} in the same folder.`,
        400,
        [],
        'model_incomplete'
      );
  }
  found.parts = parts as ClipParts;
  return found;
};
