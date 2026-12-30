// A picture, for the engine and for the caller.
import os from 'node:os';
import path from 'node:path';
import { planPicture, tooBigToDraw, type PicturePlan } from '@ogai/router';
import { isBlank } from './blank.js';
import type { MediaKind } from './kind.js';
import { engineFlags, filesBytes, memoryPlans } from './setup.js';

type Pictures = { base64: string; seed: number }[];

export const PICTURE: MediaKind<PicturePlan, Pictures> = {
  type: 'image',
  noun: 'picture',
  route: '/sdcpp/v1/img_gen',
  plan: (input, files, saved) =>
    planPicture(input, files.main, {
      width: saved('width'),
      height: saved('height'),
      steps: saved('steps'),
      guidance: saved('cfg_scale')
    }),
  tooBig: files => tooBigToDraw(filesBytes(files), os.totalmem()),
  flags: engineFlags,
  savings: (files, _plan, device, asked, keptWhole) => memoryPlans(files, device, asked, keptWhole),
  /** Its steps and guidance go inside `sample_params`: outside, the engine ignores them. */
  body: (plan, seed, previews) => ({
    prompt: plan.prompt,
    negative_prompt: plan.negativePrompt,
    width: plan.width,
    height: plan.height,
    seed,
    batch_count: plan.count,
    sample_params: {
      sample_steps: plan.steps,
      sample_method: plan.sampler,
      ...(plan.scheduler ? { scheduler: plan.scheduler } : {}),
      guidance: { txt_cfg: plan.guidance }
    },
    ...(plan.references.length ? { ref_images: plan.references } : {}),
    ...(plan.start ? { init_image: plan.start.image, strength: plan.start.strength } : {}),
    ...(plan.loras.length
      ? { lora: plan.loras.map(lora => ({ path: path.basename(lora.path), multiplier: lora.weight })) }
      : {}),
    // Left out when it isn't needed: a chip may tile on its own account.
    ...(plan.tiled ? { vae_tiling_params: { enabled: true } } : {}),
    // A rough look after every step, which needs no other model.
    ...(previews ? { preview: 'proj', preview_interval: 1 } : {}),
    output_format: 'png'
  }),
  step: (_plan, { completed, total }) => ({ step: completed ?? 0, total: total ?? undefined }),
  made({ result }, seed) {
    const pictures = (result?.images ?? []).flatMap(({ b64_json }, i) =>
      b64_json ? [{ base64: b64_json, seed: seed + i }] : []
    );
    return pictures.length ? pictures : undefined;
  },
  blank: pictures => pictures.some(({ base64 }) => isBlank(Buffer.from(base64, 'base64'))),
  reply: (model, { width, height, steps, guidance }, pictures, ran_on) => ({
    created: Math.floor(Date.now() / 1000),
    model,
    size: `${width}x${height}`,
    // What the model's own settings filled in, for a caller that shows them.
    steps,
    guidance,
    data: pictures.map(({ base64, seed }) => ({ b64_json: base64, mime_type: 'image/png', seed })),
    ran_on
  })
};
