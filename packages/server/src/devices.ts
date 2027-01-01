import type { CardMemory } from './machine.js';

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

const largest = (cards: readonly CardMemory[]): CardMemory | undefined =>
  [...cards].sort((a, b) => b.totalMB - a.totalMB)[0];
const emptiest = (cards: readonly CardMemory[]): CardMemory | undefined =>
  [...cards].sort((a, b) => b.freeMB - a.freeMB)[0];

/** What a card's memory is asked for. */
export type CardWork = 'chat size' | 'chat room' | 'picture' | 'speech';
/** Asks a chip for the memory of the card this work goes on. */
export type AskCard = (chip: string, work: CardWork) => Promise<CardMemory | undefined>;

/**
 * Which card's memory counts for a kind of work, with more than one here. Each engine picks its own way:
 * - llama.cpp shares a model out over every separate card, by what each has free. How big a model can be goes by the
 *   largest, and how many chats fit now by the one with the most free. Both promise less than all the cards together.
 * - stable-diffusion.cpp puts a picture or a clip on the separate card with the most free.
 * - whisper.cpp takes the first one listed, whatever it is.
 * A chip inside the processor lists the computer's memory and can look larger, so a separate card goes before it.
 */
export function cardFor(work: CardWork, cards: readonly ListedDevice[]): CardMemory | undefined {
  const known = (some: readonly ListedDevice[]): CardMemory[] => some.flatMap(({ memory }) => memory ?? []);
  if (work === 'speech') return known(cards)[0];
  const separate = known(cards.filter(({ name }) => !BUILT_IN.some(builtIn => builtIn.test(name))));
  return (work === 'chat size' ? largest : emptiest)(separate.length ? separate : known(cards));
}

/** Whether an engine printed a list at all. stable-diffusion.cpp always names the processor in its own. */
export const isDeviceList = (text: string): boolean => /^(Available devices:|CPU\t)/im.test(text);
