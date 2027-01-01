/** The files a picture model in a folder must have before LocalDreamModule.kt can start it. */

/** 'qnn': built for a Snapdragon's NPU. 'mnn': the processor and the GPU. */
export type PictureFolderKind = 'qnn' | 'mnn';

/** The picture network's own file. It tells the kinds apart: a Snapdragon folder also carries an .mnn text part. */
export const PICTURE_NETWORK: Readonly<Record<PictureFolderKind, string>> = { qnn: 'unet.bin', mnn: 'unet.mnn' };

/** The text part: one of these. The first is the newest, and is what a person is told when there is none. */
const TEXT_PART: Readonly<Record<PictureFolderKind, readonly string[]>> = {
  qnn: ['clip_v2.mnn', 'clip.mnn', 'clip.bin'],
  mnn: ['clip_v2.mnn', 'clip.mnn']
};
const ALWAYS = ['pos_emb.bin', 'token_emb.bin', 'tokenizer.json'];
const DECODER: Readonly<Record<PictureFolderKind, string>> = { qnn: 'vae_decoder.bin', mnn: 'vae_decoder.mnn' };

/**
 * The files that are missing or empty, from what lies beside the picture network. The encoder is left out: the engine
 * takes it when it is there. In an .mnn model each part keeps its weights in a file of its own; a Snapdragon folder's
 * .mnn text part carries them inside.
 */
export function missingPictureFiles(
  files: readonly { name: string; size: number }[],
  kind: PictureFolderKind
): string[] {
  const whole = new Set(files.filter(({ size }) => size > 0).map(({ name }) => name));
  const needed = [...ALWAYS, PICTURE_NETWORK[kind], DECODER[kind]];
  if (!TEXT_PART[kind].some(name => whole.has(name))) needed.push(TEXT_PART[kind][0]);
  if (kind === 'mnn') needed.push(...[...whole].filter(name => name.endsWith('.mnn')).map(name => `${name}.weight`));
  return [...new Set(needed)].filter(name => !whole.has(name));
}
