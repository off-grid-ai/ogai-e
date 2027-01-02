// How the picture engine is started for a model: its files, its chip's memory, and the add-ons a request names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cardKeepsAll, pictureFamily, type PicturePlan } from '@ogai/router';
import { checkpointFile } from '../chat-slots.js';
import { coreQuota, nvidiaMemory, usableCores } from '../machine.js';

/** The flag each extra file of a model goes in. Lemonade itself passes `main`, `text_encoder`, `t5xxl` and `vae`. */
const FILE_FLAGS: Record<string, string> = {
  vision: '--llm_vision',
  clip_l: '--clip_l',
  clip_g: '--clip_g'
};
/** Flags that change nothing for a picture that has no use for them, so an engine that has them is not restarted. */
const HARMLESS = new Set(['--llm_vision', '--lora-model-dir']);

export type ModelFiles = Record<string, string> & { main: string };

export const onDisk = (file: string): string | undefined => (path.isAbsolute(file) ? file : checkpointFile(file));

/** What a model's files weigh together. One file can hold two of its parts, and is counted once. The small decoder
 *  stands in for another file, so it is not counted. */
export function filesBytes(files: ModelFiles): number {
  const parts = Object.entries(files).filter(([kind]) => kind !== 'tiny_decoder');
  const once = new Set(parts.map(([, file]) => onDisk(file)));
  return [...once].reduce((sum, file) => sum + ((file && fs.statSync(file, { throwIfNoEntry: false })?.size) || 0), 0);
}

const wrong = (message: string): Error => Object.assign(new Error(message), { status: 400 });

/** One flag and its value, written so Lemonade reads a path with spaces as one word. */
export function fileFlag(flag: string, file: string): [string, string] {
  if (/["'\r\n]/.test(file)) throw wrong(`This path has a quote in it, which the picture engine can't take: ${file}`);
  return [flag, `"${file}"`];
}

/** Flags every model is started with. Two cores stay free, so the computer still answers. */
export const baseFlags = (): Map<string, string> =>
  new Map([
    ['-t', String(Math.max(1, usableCores(os.availableParallelism(), coreQuota()) - 2))],
    ['--diffusion-fa', '']
  ]);

/** The engine's flags for this picture, by name. `saveMemory` keeps the model in the computer's memory and moves its
 *  parts to the graphics card as they are needed. */
export function engineFlags(files: ModelFiles, plan: PicturePlan, saveMemory: boolean): Map<string, string> {
  const flags = baseFlags();
  if (saveMemory) {
    flags.set('--offload-to-cpu', '');
    if (pictureFamily(files.main) === 'z-image') flags.set('--vae-on-cpu', '');
  }
  for (const [kind, flag] of Object.entries(FILE_FLAGS))
    if (files[kind]) flags.set(...fileFlag(flag, onDisk(files[kind]) ?? files[kind]));
  if (plan.fastDecoder) {
    if (!files.tiny_decoder)
      throw wrong('This model has no small decoder. Add its file as "tiny_decoder" when you pull the model.');
    flags.set(...fileFlag('--taesd', onDisk(files.tiny_decoder) ?? files.tiny_decoder));
  }
  const folder = loraFolder(plan);
  if (folder) flags.set(...fileFlag('--lora-model-dir', folder));
  return flags;
}

/** The engine reads LoRAs from one folder, given when it starts. */
function loraFolder({ loras }: PicturePlan): string | undefined {
  const folders = new Set(loras.map(lora => path.dirname(lora.path)));
  if (loras.some(lora => !path.isAbsolute(lora.path))) throw wrong('Give the whole path of each LoRA file.');
  const missing = loras.find(lora => !fs.existsSync(lora.path));
  if (missing) throw wrong(`There is no LoRA at ${missing.path}.`);
  if (folders.size > 1) throw wrong('Put the LoRAs of one picture in the same folder.');
  return [...folders][0];
}

export const writeFlags = (flags: Map<string, string>): string =>
  [...flags].map(([flag, value]) => (value ? `${flag} ${value}` : flag)).join(' ');

/** Whether an engine started with `running` can draw what needs `wanted`. */
export function canStay(running: string, wanted: Map<string, string>): boolean {
  let rest = ` ${running} `;
  for (const [flag, value] of wanted) {
    const written = ` ${writeFlags(new Map([[flag, value]]))} `;
    if (!rest.includes(written)) return false;
    rest = rest.replace(written, ' ');
  }
  for (const flag of HARMLESS) rest = rest.replace(new RegExp(` ${flag} "[^"]*" `), ' ');
  return !rest.trim();
}

/** Whether to save the card's memory, in the order to try. A model in one file is small enough to stay whole; one made
 *  of parts stays on an NVIDIA card with clear room for all of it, and is moved in and out anywhere else. */
export async function memoryPlans(
  files: ModelFiles,
  device: string,
  asked: boolean,
  keptWhole: boolean
): Promise<boolean[]> {
  if (pictureFamily(files.main) === 'checkpoint') return [false];
  if (asked || device !== 'cuda') return [true];
  // A model that already sits there whole takes the very room this would look for.
  if (keptWhole) return [false, true];
  const card = await nvidiaMemory('picture');
  return cardKeepsAll(filesBytes(files), card ? card.freeMB * 2 ** 20 : undefined) ? [false, true] : [true];
}
