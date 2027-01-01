import { largest, type CardMemory } from './machine.js';

/** What an engine calls its devices in its list, by the chip it was built for. */
export const DEVICE_NAMES: Record<string, string> = { cuda: 'CUDA', vulkan: 'Vulkan', metal: 'MTL' };

/** Drivers that show up as a Vulkan card and draw on the processor. Their memory is the computer's own. */
const SOFTWARE = /llvmpipe|lavapipe|softpipe|swiftshader|basic render driver/i;

/** Graphics chips inside a processor, by the names their drivers give. Their memory is the computer's own. */
const BUILT_IN = [
  /\bRyzen\b|\bProcessor\b/i,
  /\bRadeon(?:\(TM\))?(?: RX)?(?: Vega \d+| \d{3,4}[MS])? Graphics\b/i,
  /\bRadeon(?:\(TM\))? \d{3}M\b/i,
  /\bIntel\b.*(?:\bU?HD Graphics|\bIris\b|\(R\) Graphics)/i,
  /\bArc(?:\(TM\))? (?:Graphics|\d{3}[HTUV])\b/i
];

/** A graphics card as an engine lists it. */
export interface ListedDevice {
  name: string;
  memory?: CardMemory;
}

/** The real cards of this chip in what an engine printed for `--list-devices`: `Vulkan0: NAME (8188 MiB, 7800 MiB free)`
 *  from llama.cpp, `Vulkan0<TAB>NAME` from stable-diffusion.cpp. */
export function cardsIn(list: string, chip: string): ListedDevice[] {
  const label = new RegExp(`^${DEVICE_NAMES[chip]}\\d+[:\\t]`, 'i');
  return list
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => label.test(line) && !SOFTWARE.test(line))
    .map(line => line.replace(label, '').trim())
    .map(text => {
      const memory = /\((\d+) MiB, (\d+) MiB free\)/.exec(text);
      return {
        name: (memory ? text.slice(0, memory.index) : text).trim(),
        ...(memory ? { memory: { totalMB: Number(memory[1]), freeMB: Number(memory[2]) } } : {})
      };
    });
}

/** The largest card a chat can use. llama.cpp shares a chat out over every separate card, and leaves the chip inside the
 *  processor alone when there is one, though that chip lists the computer's memory and can look larger. */
export function largestChatCard(cards: readonly ListedDevice[]): CardMemory | undefined {
  const separate = cards.filter(({ name }) => !BUILT_IN.some(known => known.test(name)));
  return largest((separate.length ? separate : cards).flatMap(({ memory }) => memory ?? []));
}

/** Whether an engine printed a list at all. stable-diffusion.cpp always names the processor in its own. */
export const isDeviceList = (text: string): boolean => /^(Available devices:|CPU\t)/im.test(text);
