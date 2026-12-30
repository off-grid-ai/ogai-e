// How a picture is made: what each family of models needs, the settings it draws best with, and what a request may ask
// for. One set of rules for every host, so a computer and a phone draw the same picture from the same request.

/** How the picture engine loads a model: one complete file, or a transformer with its text encoder and VAE beside it. */
export type PictureFamily = 'checkpoint' | 'qwen-image-2.1' | 'z-image' | 'flux2-klein' | 'flux3-klein';

const FAMILIES: readonly { family: PictureFamily; name: RegExp }[] = [
  { family: 'qwen-image-2.1', name: /qwen[-_\s]?image[-_\s]?2[-._]?1/i },
  { family: 'z-image', name: /z[-_\s]?image/i },
  { family: 'flux2-klein', name: /flux[\s._-]*2[\s._-]*klein/i },
  { family: 'flux3-klein', name: /flux[\s._-]*3[\s._-]*(?:image[\s._-]*)?klein/i }
];

const fileName = (file: string): string => file.split(/[\\/:]/).at(-1) ?? file;

/** The family of a model, from its file's name. The folder it is in says nothing. */
export function pictureFamily(file: string): PictureFamily {
  const name = fileName(file);
  return FAMILIES.find(known => known.name.test(name))?.family ?? 'checkpoint';
}

export interface PictureDefaults {
  /** Pixels on each side. */
  size: number;
  steps: number;
  guidance: number;
  sampler: string;
  /** Left out, the engine picks the model's own schedule. */
  scheduler?: string;
}

/** SD Turbo and SDXL Turbo, by any of their names. DreamShaper Turbo is a different model. */
const STABILITY_TURBO = /(?<![a-z0-9])sd[-_\s]?(?:xl[-_\s]?)?turbo/i;
const isXL = (name: string): boolean => /xl|lightning/i.test(name);

/** Transformers sample with Euler on their own schedule. klein and the turbo models are distilled: no guidance, few
 *  steps. */
const TRANSFORMERS: Record<Exclude<PictureFamily, 'checkpoint'>, PictureDefaults> = {
  'qwen-image-2.1': { size: 1024, steps: 40, guidance: 6, sampler: 'euler' },
  // 768 is 44% fewer pixels than 1024, and a transformer's time and memory follow the pixels.
  'z-image': { size: 768, steps: 8, guidance: 1, sampler: 'euler' },
  'flux2-klein': { size: 1024, steps: 4, guidance: 1, sampler: 'euler' },
  'flux3-klein': { size: 1024, steps: 16, guidance: 1, sampler: 'euler' }
};

/** The settings a model draws best with, used for whatever a request leaves out. */
export function pictureDefaults(file: string): PictureDefaults {
  const name = fileName(file);
  const family = pictureFamily(name);
  const distilled = /lightning|turbo|dmd2?|hyper/i.test(name);
  if (family === 'qwen-image-2.1' && distilled) return { ...TRANSFORMERS[family], steps: 8, guidance: 1 };
  if (family !== 'checkpoint') return TRANSFORMERS[family];
  // Their model cards: 1 to 4 steps, no guidance, 512x512, Euler on trailing timesteps. Over the same seeds two steps
  // drew a bicycle with a loose wheel where four drew it whole.
  if (STABILITY_TURBO.test(name))
    return { size: 512, steps: 4, guidance: 1, sampler: 'euler', scheduler: 'sgm_uniform' };
  // Few-step models smear on the plain schedule and show rainbow edges at 4 steps.
  if (distilled) return { size: 512, steps: 10, guidance: 2, sampler: 'dpm++2m', scheduler: 'karras' };
  return { size: fullSize(name), steps: 28, guidance: 7, sampler: 'dpm++2m', scheduler: 'discrete' };
}

function fullSize(name: string): number {
  if (isXL(name)) return 1024;
  return /v2-1|v2\.1/i.test(name) ? 768 : 512;
}

/** Lifts most pictures when the caller sends no words of their own. It leaves out "text", which would fight a prompt
 *  that asks for a sign. */
export const PICTURE_NEGATIVE =
  'blurry, low quality, low resolution, jpeg artifacts, deformed, disfigured, bad anatomy, extra limbs, watermark, signature, grainy, oversaturated';

/** How far a picture may move away from the one it starts from. */
const STRENGTH = 0.75;
const MAX_REFERENCES = 4;

/** What a model does with a picture it is given: reads several as references, starts from one, or neither. */
export function pictureEdits(file: string): 'references' | 'start' | 'none' {
  const family = pictureFamily(file);
  if (family === 'z-image') return 'none';
  return family === 'checkpoint' ? 'start' : 'references';
}

/** A small add-on that changes a model's style or subject. */
export interface PictureLora {
  /** Its file, on the machine that draws. */
  path: string;
  weight: number;
}

/** One picture, with every setting decided. */
export interface PicturePlan {
  prompt: string;
  negativePrompt: string;
  /** Pictures to make, each from the next seed. */
  count: number;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  sampler: string;
  scheduler?: string;
  /** Left out, a new one each time. */
  seed?: number;
  /** Pictures the model reads as references, as base64, in order. */
  references: string[];
  /** The picture it starts from, as base64, and how far it may move away from it. */
  start?: { image: string; strength: number };
  loras: PictureLora[];
  /** Decode in tiles: a little slower, for a fraction of the memory. */
  tiled: boolean;
  /** Draw with the small decoder: faster, softer. */
  fastDecoder: boolean;
}

type Fields = Record<string, unknown>;
type Read<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const words = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const above0 = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : undefined;
};

/** Pixels past this on a side are tiled when an SDXL model decodes them. */
const TILE_PAST = 768;

/** Settings kept with a model, which win over its family's. */
export interface SavedPictureSettings {
  width?: number;
  height?: number;
  steps?: number;
  guidance?: number;
}

/** The most pictures one request may ask for. */
const MAX_COUNT = 8;

/** What a request asks for, with the model's own settings for the rest. `saved` are the settings kept with the model. */
export function planPicture(input: Fields, file: string, saved: SavedPictureSettings = {}): Read<PicturePlan> {
  const prompt = words(input.prompt);
  if (!prompt) return bad('Describe the picture in "prompt".');
  const count = Number(input.n ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) return bad(`"n" is a number from 1 to ${MAX_COUNT}.`);
  const asked = words(input.size);
  const size = asked && asked !== 'auto' ? /^(\d+)x(\d+)$/.exec(asked) : null;
  if (asked && asked !== 'auto' && !size) return bad('"size" is written like 512x512.');
  const pictures = readPictures(input);
  if (!pictures.ok) return pictures;
  const loras = readLoras(input.loras);
  if (!loras.ok) return loras;
  const edits = pictureEdits(file);
  const name = fileName(file);
  if (pictures.value.length && edits === 'none') return bad(`${name} makes new pictures only: it can't edit one.`);
  if (pictures.value.length > (edits === 'references' ? MAX_REFERENCES : 1))
    return bad(
      edits === 'references'
        ? `${name} reads at most ${MAX_REFERENCES} pictures at once.`
        : `${name} uses one picture. Send one, or pick a model that reads several (Qwen-Image 2.1, FLUX.2 klein, FLUX 3 Image Klein).`
    );
  const best = pictureDefaults(file);
  const width = above0(size?.[1]) ?? above0(input.width) ?? saved.width ?? best.size;
  const height = above0(size?.[2]) ?? above0(input.height) ?? saved.height ?? best.size;
  const strength = above0(input.strength) ?? STRENGTH;
  if (strength > 1) return bad('"strength" is a number from 0 to 1.');
  const seed = Number(input.seed ?? -1);
  if (!Number.isInteger(seed)) return bad('"seed" is a whole number.');
  const family = pictureFamily(file);
  const fastDecoder = input.fast_decoder === true;
  const scheduler = words(input.scheduler) ?? best.scheduler;
  return {
    ok: true,
    value: {
      prompt,
      negativePrompt: words(input.negative_prompt) ?? (family === 'checkpoint' ? PICTURE_NEGATIVE : ''),
      count,
      width,
      height,
      steps: Math.round(above0(input.steps) ?? saved.steps ?? best.steps),
      guidance: above0(input.guidance ?? input.cfg_scale) ?? saved.guidance ?? best.guidance,
      sampler: words(input.sampler ?? input.sample_method) ?? best.sampler,
      ...(scheduler ? { scheduler } : {}),
      ...(seed >= 0 ? { seed } : {}),
      references: edits === 'references' ? pictures.value : [],
      ...(edits === 'start' && pictures.value[0] ? { start: { image: pictures.value[0], strength } } : {}),
      loras: loras.value,
      tiled: !fastDecoder && family === 'checkpoint' && isXL(name) && Math.max(width, height) > TILE_PAST,
      fastDecoder
    }
  };
}

/** The pictures sent with a request, as base64: a data: address, or plain base64, on its own or as OpenAI writes it. */
function readPictures(input: Fields): Read<string[]> {
  const sent = input.input_references ?? input.image ?? input.init_image;
  const list = sent === undefined || sent === null ? [] : Array.isArray(sent) ? sent : [sent];
  const read: string[] = [];
  for (const item of list) {
    const url = typeof item === 'string' ? item : (item as { image_url?: { url?: unknown } } | null)?.image_url?.url;
    if (typeof url !== 'string' || /^(?:https?|file):/i.test(url))
      return bad('Send a picture as a data: address or as base64.');
    read.push(url.startsWith('data:') ? url.slice(url.indexOf(',') + 1) : url);
  }
  return { ok: true, value: read };
}

function readLoras(sent: unknown): Read<PictureLora[]> {
  if (sent === undefined) return { ok: true, value: [] };
  if (!Array.isArray(sent)) return bad('"loras" is a list of {"path", "weight"}.');
  const loras: PictureLora[] = [];
  for (const { path, weight = 1 } of sent as { path?: unknown; weight?: unknown }[]) {
    if (!words(path) || typeof weight !== 'number' || !Number.isFinite(weight))
      return bad('"loras" is a list of {"path", "weight"}.');
    loras.push({ path: path as string, weight });
  }
  return { ok: true, value: loras };
}

// ─── Memory ──────────────────────────────────────────────────────────────────

/** Working memory on top of the files themselves. */
const WORKING_SHARE = 1.4;
/** Left for the system and everything else. A small computer gets a smaller share kept back, or it could draw nothing. */
const reserveGb = (totalGb: number): number => (totalGb <= 10 ? 4 : 6);
/** A graphics card must have this many times a model's files free before it keeps all of them. */
const CARD_MARGIN = 1.5;

/** Memory a model takes while it draws, from the size of its files. */
export const pictureMemoryBytes = (fileBytes: number): number => fileBytes * WORKING_SHARE;

/** Why this model would push the computer into swap and freeze it, or undefined when it has the room. */
export function tooBigToDraw(fileBytes: number, totalRamBytes: number): string | undefined {
  const needs = pictureMemoryBytes(fileBytes) / 1e9;
  const total = totalRamBytes / 1e9;
  if (needs <= total - reserveGb(total)) return undefined;
  return `This model needs about ${needs.toFixed(1)} GB, too much for a computer with ${total.toFixed(0)} GB. Pick a smaller one.`;
}

/** Whether a graphics card can keep the whole model at once, instead of moving its parts in and out of the
 *  computer's memory. Only when it clearly has the room: a card that runs out half way loses the picture. */
export function cardKeepsAll(fileBytes: number, freeBytes: number | undefined): boolean {
  return freeBytes !== undefined && freeBytes >= fileBytes * CARD_MARGIN;
}

// ─── Progress ────────────────────────────────────────────────────────────────

/** What a picture or a clip is doing now. */
export type MediaProgress =
  | { phase: 'loading'; device?: string }
  /** That chip could not make it, so the next one tries. */
  | { phase: 'moving'; from: string; reason: string }
  | {
      /** Reading the words, drawing step by step, or turning the result into pixels. */
      phase: 'reading' | 'drawing' | 'decoding';
      step?: number;
      total?: number;
      /** How it looks so far, as a data: address. */
      preview?: string;
    };
