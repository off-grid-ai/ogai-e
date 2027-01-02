// A clip, for the engine and for the caller.
import path from 'node:path';
import { cardHolds, cardKeepsAll, clipMemoryBytes, planClip, wan22MemoryBytes, type ClipPlan } from '@ogai/router';
import { nvidiaMemory } from '../machine.js';
import { keepClip } from './clip-files.js';
import type { MediaKind } from './kind.js';
import { baseFlags, fileFlag, filesBytes, onDisk, type ModelFiles } from './setup.js';

interface Clip {
  bytes: Buffer;
  mime: string;
  seed: number;
}

/** The flag each extra file of a video model goes in. */
const FILE_FLAGS: Record<string, string> = { embeddings: '--embeddings-connectors', audio_vae: '--audio-vae' };

const WAN22_DECODER = /wan2\.2_vae/i;

const upscalerName = (file: string): string => path.basename(file).replace(/\.\w+$/, '');

/** A model with a second pass weighs about 50 GB: its parts come off the disk, so they never fill the memory. */
function clipFlags(files: ModelFiles, plan: ClipPlan, saving: boolean, device: string): Map<string, string> {
  const flags = baseFlags();
  if (saving && files.upscaler) flags.set('--params-backend', 'disk');
  else if (saving) flags.set('--offload-to-cpu', '');
  for (const [kind, flag] of Object.entries(FILE_FLAGS))
    if (files[kind]) flags.set(...fileFlag(flag, onDisk(files[kind]) ?? files[kind]));
  if (files.upscaler)
    flags.set(...fileFlag('--hires-upscalers-dir', path.dirname(onDisk(files.upscaler) ?? files.upscaler)));
  const small = plan.smallDecoder && files.tiny_decoder;
  // The small decoder takes seconds where the full one takes minutes, and it always works in tiles: 121 frames at
  // 832x480 took 5.6 GB in tiles on an M5 Pro, and asked for 30.6 GB without them.
  if (small) flags.set(...fileFlag('--taesd', onDisk(small) ?? small));
  if (small || saving) flags.set('--vae-tiling', '');
  // Wan 2.2's full decoder is slower on a Mac's graphics chip than on its processor.
  if (!small && device === 'metal' && WAN22_DECODER.test(files.vae ?? '')) flags.set('--backend', 'vae=cpu');
  return flags;
}

export const CLIP: MediaKind<ClipPlan, Clip> = {
  type: 'video',
  noun: 'clip',
  route: '/sdcpp/v1/vid_gen',
  plan: (input, files, saved) =>
    planClip(input, files, {
      width: saved('width'),
      height: saved('height'),
      frames: saved('video_frames'),
      fps: saved('fps'),
      steps: saved('steps'),
      guidance: saved('cfg_scale')
    }),
  flags: clipFlags,
  async savings(files, plan, device, asked, keptWhole) {
    if (asked || device !== 'cuda') return [true];
    if (keptWhole) return [false, true];
    const card = await nvidiaMemory('picture');
    const free = card ? card.freeMB * 2 ** 20 : undefined;
    const bytes = filesBytes(files);
    const fullWan22 = WAN22_DECODER.test(files.vae ?? '') && !(plan.smallDecoder && files.tiny_decoder);
    const fits = fullWan22
      ? cardHolds(wan22MemoryBytes(bytes, plan), free)
      : cardKeepsAll(clipMemoryBytes(bytes, plan), free);
    return fits ? [false, true] : [true];
  },
  body(plan, seed, previews) {
    const { second } = plan;
    const part = second ? 2 : 1;
    return {
      prompt: plan.prompt,
      negative_prompt: plan.negativePrompt,
      width: plan.width / part,
      height: plan.height / part,
      video_frames: plan.frames,
      fps: plan.fps,
      seed,
      sample_params: {
        sample_steps: plan.steps,
        sample_method: plan.sampler,
        ...(plan.flowShift ? { flow_shift: plan.flowShift } : {}),
        ...(plan.sigmas ? { custom_sigmas: plan.sigmas } : {}),
        guidance: { txt_cfg: plan.guidance }
      },
      ...(second
        ? {
            hires: {
              enabled: true,
              upscaler: upscalerName(second.upscaler),
              scale: part,
              steps: second.steps,
              custom_sigmas: second.sigmas
            }
          }
        : {}),
      ...(plan.start ? { init_image: plan.start } : {}),
      ...(plan.references.length ? { ref_images: plan.references } : {}),
      ...(plan.references.length && plan.referenceStrength ? { vace_strength: plan.referenceStrength } : {}),
      ...(previews ? { preview: 'proj', preview_interval: 1 } : {}),
      // Every build of the engine writes AVI, and it keeps the sound.
      output_format: 'avi'
    };
  },
  step({ steps, second }, { completed, pass = 1 }) {
    const before = second && pass > 1 ? steps : 0;
    return { step: before + (completed ?? 0), total: steps + (second?.steps ?? 0) };
  },
  made: ({ result }, seed) =>
    result?.b64_json
      ? { bytes: Buffer.from(result.b64_json, 'base64'), mime: result.mime_type ?? 'video/x-msvideo', seed }
      : undefined,
  blank: () => false,
  reply(model, { width, height, frames, fps, steps, guidance }, { bytes, mime, seed }, ran_on, origin) {
    const id = keepClip(bytes, mime);
    return {
      id,
      object: 'video',
      status: 'completed',
      created_at: Math.floor(Date.now() / 1000),
      model,
      size: `${width}x${height}`,
      frames,
      fps,
      seconds: frames / fps,
      steps,
      guidance,
      seed,
      mime_type: mime,
      url: `${origin}/v1/videos/${id}/content`,
      ran_on
    };
  }
};
