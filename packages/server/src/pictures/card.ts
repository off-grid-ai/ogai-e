// The name of the card a picture is made on, as the picture engine lists it: `Vulkan0<TAB>AMD Radeon RX 7900 XTX`.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { engineBin, engineEnv, type EngineFolder } from '../lemonade.js';

const run = promisify(execFile);

/** What the engine calls a device of each chip, and what people call the chip. */
const CHIPS: Record<string, { device: string; name: string }> = {
  cuda: { device: 'CUDA', name: 'CUDA' },
  vulkan: { device: 'Vulkan', name: 'Vulkan' },
  metal: { device: 'MTL', name: 'Metal' }
};
/** Programs that draw on the processor and are listed as cards. */
const NO_CARD = /llvmpipe|lavapipe|softpipe|swiftshader|basic render driver/i;

const asked = new Map<string, Promise<string | undefined>>();

/** `CUDA (NVIDIA RTX PRO 6000)`: the chip and its card. Undefined for the processor, or when the engine names none. */
export function cardName(folder: EngineFolder, chip: string): Promise<string | undefined> {
  if (!CHIPS[chip]) return Promise.resolve(undefined);
  const program = engineBin(folder, 'sd', chip);
  const known = asked.get(program) ?? listed(folder, program, chip);
  asked.set(program, known);
  return known;
}

async function listed(folder: EngineFolder, program: string, chip: string): Promise<string | undefined> {
  const { device, name } = CHIPS[chip];
  const env = engineEnv(folder);
  // Its own libraries first: another chip's build of the same ones finds no device.
  if (process.platform === 'linux') env.LD_LIBRARY_PATH = `${path.dirname(program)}:${env.LD_LIBRARY_PATH}`;
  try {
    const { stdout, stderr } = await run(program, ['--list-devices'], { timeout: 30_000, env, windowsHide: true });
    const line = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .find(each => new RegExp(`^${device}\\d+\\t`, 'i').test(each) && !NO_CARD.test(each));
    const card = line?.split('\t')[1]?.trim();
    return card ? `${name} (${card})` : undefined;
  } catch {
    return undefined;
  }
}
