// The name of the card a picture is made on, as the picture engine lists it: `Vulkan0<TAB>AMD Radeon RX 7900 XTX`.
import { engineBin, engineCards, type EngineFolder } from '../lemonade.js';

/** What people call each chip. */
const CHIPS: Record<string, string> = { cuda: 'CUDA', vulkan: 'Vulkan', metal: 'Metal' };

const asked = new Map<string, Promise<string | undefined>>();

/** `CUDA (NVIDIA RTX PRO 6000)`: the chip and its card. Undefined for the processor, or when the engine names none. */
export function cardName(folder: EngineFolder, chip: string): Promise<string | undefined> {
  if (!CHIPS[chip]) return Promise.resolve(undefined);
  const program = engineBin(folder, 'sd', chip);
  const known = asked.get(program) ?? listed(program, chip);
  asked.set(program, known);
  return known;
}

async function listed(program: string, chip: string): Promise<string | undefined> {
  const [card] = (await engineCards(program, 'sd', chip)).cards;
  return card?.name ? `${CHIPS[chip]} (${card.name})` : undefined;
}
