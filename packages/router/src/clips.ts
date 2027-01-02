// How a clip is made: the settings each video model was trained with, and what a request may ask for. One set of rules
// for every host, as pictures.ts has them for pictures.
import { above0, atLeast0, bad, fileName, readPictures, words, type Fields, type Read } from './reading';

/** What a video model needs to be told, from its publisher's own code and model card. */
interface ClipModel {
  name: RegExp;
  width: number;
  height: number;
  frames: number;
  fps: number;
  steps: number;
  guidance: number;
  sampler: string;
  /** Left out, the engine picks the model's own. */
  flowShift?: number;
  negative?: string;
  /** It can start from a picture. */
  starts: boolean;
  /** Sides are a multiple of this. */
  sizeStep: number;
  /** Frames are a multiple of this, plus one. */
  frameStep: number;
  maxFrames: number;
  /** Below this it draws noise. Sideways for an upright clip. */
  smallest?: { width: number; height: number };
  /** It draws at half size, doubles it with its upscaler, and goes over it again. */
  second?: { steps: number; sigmas: number[]; firstSigmas: { steps: number; values: number[] } };
  /** It reads JSON captions: plain words come out as noise. */
  jsonPrompt?: boolean;
}

/** wan/configs/shared_config.py of Wan 2.1 and 2.2: holds a clip away from still frames, subtitles and bad hands. */
const WAN_NEGATIVE =
  '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走';
/** DEFAULT_NEGATIVE_PROMPT in ltx-pipelines utils/constants.py. */
const LTX_NEGATIVE =
  'has_subtitles, has_blurbox, transition from black, transition to black, speech_ending_short, ' +
  'blurry, out of focus, overexposed, underexposed, low contrast, washed out colors, excessive noise, ' +
  'grainy texture, poor lighting, flickering, motion blur, distorted proportions, unnatural skin tones, ' +
  'deformed facial features, asymmetrical face, missing facial features, extra limbs, disfigured hands, ' +
  'wrong hand count, artifacts around text, inconsistent perspective, camera shake, incorrect depth of ' +
  'field, background too sharp, background clutter, distracting reflections, harsh shadows, inconsistent ' +
  'lighting direction, color banding, cartoonish rendering, 3D CGI look, unrealistic materials, uncanny ' +
  'valley effect, incorrect ethnicity, wrong gender, exaggerated expressions, wrong gaze direction, ' +
  'mismatched lip sync, silent or muted audio, distorted voice, robotic voice, echo, background noise, ' +
  'off-sync audio, incorrect dialogue, added dialogue, repetitive speech, jittery movement, awkward ' +
  'pauses, incorrect timing, unnatural transitions, inconsistent framing, tilted camera, flat lighting, ' +
  'inconsistent tone, cinematic oversaturation, stylized filters, or AI artifacts.';
/** DEFAULT_NEGATIVE_PROMPT in LingBot's pipeline_lingbot_video.py. */
const LINGBOT_NEGATIVE =
  '{"universal_negative": {"visual_quality": ["low quality", "worst quality", "blurry", "pixelated", "jpeg artifacts", "low resolution", "unstable color", "color flicker", "underexposed", "overexposed", "invisible subject", "subject hidden in darkness"], "artistic_style": ["painting", "illustration", "drawing", "cartoon", "3d render", "cgi", "sketch", "digital art"], "composition_and_content": ["text", "watermark", "signature", "logo", "subtitles", "pillarboxed", "side bars", "portrait image in landscape frame"], "temporal_and_motion_stability": ["flickering", "jittery", "motion blur", "temporal inconsistency", "warping", "morphing", "incoherent motion", "unnatural movement", "static object with sudden jump", "frame-to-frame inconsistency"], "material_and_structure": ["plastic-like glass", "unrealistic texture", "deformed bottle", "liquid freezing improperly", "distorted reflections"]}}';

const PLAIN: Omit<ClipModel, 'name'> = {
  width: 832,
  height: 480,
  frames: 17,
  fps: 16,
  steps: 20,
  guidance: 6,
  sampler: 'euler',
  starts: false,
  sizeStep: 16,
  frameStep: 4,
  maxFrames: 121
};
const TRAINED_AT_480P = { width: 832, height: 480 };
const LTX: Omit<ClipModel, 'name'> = {
  ...PLAIN,
  width: 768,
  height: 512,
  frames: 33,
  fps: 24,
  steps: 30,
  guidance: 3,
  negative: LTX_NEGATIVE,
  sizeStep: 32,
  frameStep: 8
};
const WAN22: Omit<ClipModel, 'name'> = {
  ...PLAIN,
  fps: 24,
  steps: 50,
  guidance: 5,
  flowShift: 5,
  negative: WAN_NEGATIVE,
  starts: true,
  smallest: TRAINED_AT_480P
};

// Steps, guidance, shift and frames a second are each publisher's own. Sizes and lengths are what a home computer makes
// in a sitting, inside what the model was trained on. The engine has no flow-matching UniPC, so Wan and LingBot use
// Euler, its flow-matching default.
const MODELS: readonly ClipModel[] = [
  {
    // The distilled model in Lightricks' two passes, each on fixed noise levels, with sound.
    ...LTX,
    name: /^ltx[._-]2[._-]5[._-]22b[._-]distilled/i,
    width: 1280,
    height: 704,
    frames: 121,
    steps: 8,
    guidance: 1,
    // Each side is halved for the first pass, and the half is a multiple of 32 too.
    sizeStep: 64,
    maxFrames: 169,
    second: {
      steps: 3,
      sigmas: [0.909375, 0.725, 0.421875, 0],
      firstSigmas: { steps: 8, values: [1, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0] }
    }
  },
  { ...LTX, name: /^ltx[._-]2[._-]5/i, width: 960, height: 544, starts: true },
  { ...LTX, name: /^ltx[._-]2/i },
  {
    // It takes 4 steps and no guidance; more burn the picture. LCM is the engine's predict-then-renoise sampler, which
    // is how it was distilled: sharper than Euler on every seed tried. Below 960x544 broken tiles cover many clips.
    ...WAN22,
    name: /^wan2[._-]?2.*ti2v.*turbo/i,
    width: 960,
    height: 544,
    steps: 4,
    guidance: 1,
    sampler: 'lcm',
    flowShift: 8,
    negative: undefined
  },
  { ...WAN22, name: /^wan2[._-]?2.*ti2v/i },
  { ...PLAIN, name: /^wan2[._-]?1/i, steps: 50, flowShift: 8, negative: WAN_NEGATIVE, smallest: TRAINED_AT_480P },
  { ...PLAIN, name: /^hunyuanvideo/i, width: 848, frames: 33, fps: 24, steps: 50, flowShift: 5 },
  {
    ...PLAIN,
    name: /^lingbot[._-]video/i,
    fps: 24,
    steps: 40,
    guidance: 3,
    flowShift: 3,
    negative: LINGBOT_NEGATIVE,
    jsonPrompt: true
  }
];

const clipModel = (file: string): Omit<ClipModel, 'name'> => {
  const name = fileName(file);
  return MODELS.find(known => known.name.test(name)) ?? PLAIN;
};

/** Whether a video model can start from a picture. */
export const clipStarts = (file: string): boolean => clipModel(file).starts;

/** One clip, with every setting decided. */
export interface ClipPlan {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  steps: number;
  guidance: number;
  sampler: string;
  flowShift?: number;
  /** The noise level of each step, for a model that has fixed ones. */
  sigmas?: number[];
  /** Left out, a new one each time. */
  seed?: number;
  /** The picture it starts from, as base64. */
  start?: string;
  /** Pictures of who or what is in it, as base64, for a model that reads them. */
  references: string[];
  /** How closely it keeps to them. */
  referenceStrength?: number;
  /** Go over it again at full size: the first pass is then drawn at half of it. */
  second?: { steps: number; sigmas: number[]; upscaler: string };
  /** Turn it into pixels with the model's small decoder, when it has one. */
  smallDecoder: boolean;
}

/** Settings kept with a model, which win over its publisher's. */
export interface SavedClipSettings {
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  steps?: number;
  guidance?: number;
}

const SMALLEST_SIDE = 128;
const MOST_REFERENCES = 4;

/** What a request asks for, with the model's own settings for the rest. A size or length the model can't draw becomes
 *  the nearest one it can, and the reply says which. */
export function planClip(
  input: Fields,
  files: { main: string; upscaler?: string },
  saved: SavedClipSettings = {}
): Read<ClipPlan> {
  const prompt = words(input.prompt);
  if (!prompt) return bad('Describe the clip in "prompt".');
  const asked = words(input.size);
  const size = asked && asked !== 'auto' ? /^(\d+)x(\d+)$/.exec(asked) : null;
  if (asked && asked !== 'auto' && !size) return bad('"size" is written like 832x480.');
  const start = readPictures(input.image ?? input.init_image ?? input.input_reference);
  if (!start.ok) return start;
  if (start.value.length > 1) return bad('A clip starts from one picture.');
  const references = readPictures(input.input_references);
  if (!references.ok) return references;
  if (references.value.length > MOST_REFERENCES) return bad(`A clip reads at most ${MOST_REFERENCES} pictures.`);
  const model = clipModel(files.main);
  if (start.value.length && !model.starts) return bad(`${fileName(files.main)} makes clips from words only.`);
  const seed = Number(input.seed ?? -1);
  if (!Number.isInteger(seed)) return bad('"seed" is a whole number.');

  const fps = above0(input.fps) ?? saved.fps ?? model.fps;
  const seconds = above0(input.seconds);
  const frames =
    above0(input.frames) ?? (seconds === undefined ? undefined : seconds * fps) ?? saved.frames ?? model.frames;
  // A phone that cannot hold the size a model was trained at may still draw a smaller clip, by asking for it.
  const { width, height } = nearestSize(
    input.allow_small === true ? { ...model, smallest: undefined } : model,
    above0(size?.[1]) ?? above0(input.width) ?? saved.width ?? model.width,
    above0(size?.[2]) ?? above0(input.height) ?? saved.height ?? model.height
  );
  const steps = Math.round(above0(input.steps) ?? saved.steps ?? model.steps);
  const second = files.upscaler ? model.second : undefined;
  const referenceStrength = above0(input.reference_strength);
  return {
    ok: true,
    value: {
      prompt: model.jsonPrompt ? asCaption(prompt) : prompt,
      negativePrompt: words(input.negative_prompt) ?? model.negative ?? '',
      width,
      height,
      frames: nearestFrames(model, frames),
      fps,
      steps,
      guidance: atLeast0(input.guidance ?? input.cfg_scale) ?? saved.guidance ?? model.guidance,
      sampler: words(input.sampler ?? input.sample_method) ?? model.sampler,
      ...(model.flowShift ? { flowShift: model.flowShift } : {}),
      ...(second && steps === second.firstSigmas.steps ? { sigmas: second.firstSigmas.values } : {}),
      ...(seed >= 0 ? { seed } : {}),
      ...(start.value[0] ? { start: start.value[0] } : {}),
      references: references.value,
      ...(referenceStrength ? { referenceStrength } : {}),
      ...(second && files.upscaler
        ? { second: { steps: second.steps, sigmas: second.sigmas, upscaler: files.upscaler } }
        : {}),
      smallDecoder: input.fast_decoder !== false
    }
  };
}

function nearestSize({ sizeStep, smallest }: Omit<ClipModel, 'name'>, width: number, height: number) {
  const [leastWidth, leastHeight] = !smallest
    ? [SMALLEST_SIDE, SMALLEST_SIDE]
    : width >= height
      ? [smallest.width, smallest.height]
      : [smallest.height, smallest.width];
  if (smallest && (width < leastWidth || height < leastHeight)) return { width: leastWidth, height: leastHeight };
  const fit = (side: number, least: number): number =>
    Math.max(Math.ceil(least / sizeStep) * sizeStep, Math.round(side / sizeStep) * sizeStep);
  return { width: fit(width, leastWidth), height: fit(height, leastHeight) };
}

const nearestFrames = ({ frameStep, maxFrames }: Omit<ClipModel, 'name'>, frames: number): number =>
  Math.min(maxFrames, Math.max(1, Math.round((frames - 1) / frameStep)) * frameStep + 1);

/** Plain words as the caption the model was trained to read. A prompt that is one already stays as it is. */
function asCaption(prompt: string): string {
  try {
    const written: unknown = JSON.parse(prompt);
    if (written && typeof written === 'object' && 'caption' in written) return prompt;
  } catch {
    /* Plain words. */
  }
  return JSON.stringify({ caption: { comprehensive_description: prompt } });
}

type ClipSize = Pick<ClipPlan, 'width' | 'height' | 'frames'>;

/** Memory a clip takes on the card when everything stays there: its files, and its frames as they are worked on. */
export const clipMemoryBytes = (fileBytes: number, { width, height, frames }: ClipSize): number =>
  fileBytes + width * height * frames * 12 + 2 ** 30;

/** The same with Wan 2.2's full decoder, which takes far more than the model does when it works on the whole picture at
 *  once. Measured on an RTX PRO 6000 at 832x480, 960x544 and 1280x704, 17 and 33 frames: within 0.2 GB of all five. */
export const wan22MemoryBytes = (fileBytes: number, { width, height, frames }: ClipSize): number =>
  fileBytes + width * height * (25_600 + 88 * frames) + 2 ** 29;

/** Room a card keeps over a measured need, for what other programs take meanwhile. */
const MEASURED_MARGIN = 1.1;

/** Whether a card has the room for a need that was measured, not guessed from the files. */
export const cardHolds = (neededBytes: number, freeBytes: number | undefined): boolean =>
  freeBytes !== undefined && freeBytes >= neededBytes * MEASURED_MARGIN;
