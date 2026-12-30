// Which chat models write faster with a second, smaller file beside them, and how to load it. A model is in the list
// for a chip only once it was timed there with one fixed setting and won on an email, a question and a summary, with
// photos no slower. A win on code alone doesn't count. Pure: the caller says what device it is on.
import type { Speculative } from './loading';

/** The file that makes a model faster. */
export interface FasterFile {
  name: string;
  url: string;
  size_bytes: number;
  sha256: string;
}

export interface FasterDevice {
  /** The chip the model runs on, in the router's names: `metal`, `cuda`, `vulkan`, `cpu`, `hexagon`... */
  device: string;
  /** The memory a model can use there: all of it on Apple silicon, the graphics card's own on any other card. */
  memory_bytes: number;
  /** Space left on the disk. Left out, it is not checked. */
  free_disk_bytes?: number;
  /** The file is on the disk already, so it needs no space. */
  has_file?: boolean;
}

export interface FasterAnswers {
  file: FasterFile;
  kind: Speculative['kind'];
  /** The most tokens written ahead: the setting it was timed with. */
  max: number;
}

interface Entry extends FasterAnswers {
  /** The main file, by name. The timing holds for that file only, so another size of the same model is not matched. */
  model: string;
  /** The chips it won on, and the least memory in GB that holds both files, a 16K chat and a photo with room to spare. */
  won_on: Readonly<Record<string, { min_memory_gb: number }>>;
}

const GB = 1e9;
/** Space to leave on the disk after the download. */
const DISK_TO_SPARE = 2 * GB;

const ENTRIES: readonly Entry[] = [
  {
    model: 'Qwen3.5-9B-Q4_K_M.gguf',
    kind: 'dflash',
    max: 3,
    file: {
      name: 'qwen35-9b-dflash-Q4_K_M.gguf',
      url: 'https://huggingface.co/Anbeeld/Qwen3.5-9B-DFlash-GGUF/resolve/9bb5f9196eee5804fb7dd5c597726543989ee09f/qwen35-9b-dflash-Q4_K_M.gguf',
      size_bytes: 765959872,
      sha256: '56bf9df07d6f8b140c818d387d4758530bee1ba18f10d54982dba602471035e7'
    },
    won_on: { metal: { min_memory_gb: 24 } }
  },
  {
    model: 'Qwen3.5-4B-Q4_K_M.gguf',
    kind: 'dflash',
    max: 3,
    file: {
      name: 'qwen35-4b-dflash-Q4_K_M.gguf',
      url: 'https://huggingface.co/Anbeeld/Qwen3.5-4B-DFlash-GGUF/resolve/a79bafa7f383f8627f925250f547fe1ebbc43ff6/qwen35-4b-dflash-Q4_K_M.gguf',
      size_bytes: 381456064,
      sha256: '83586a63eab58b4ef9dd1d72de667738fcedb289e97d98d01d8df66f23df610f'
    },
    // 6.4 GB in use with a 16K chat and a photo, so an 8 GB card has no room to spare.
    won_on: { cuda: { min_memory_gb: 10 } }
  }
];

/** What makes this model faster on this device, or undefined when nothing was shown to, or it does not fit. */
export function fasterAnswers(modelFile: string, on: FasterDevice): FasterAnswers | undefined {
  const name = modelFile.split(/[\\/]/).at(-1)?.toLowerCase();
  const entry = ENTRIES.find(({ model }) => model.toLowerCase() === name);
  const won = entry?.won_on[on.device];
  if (!entry || !won || on.memory_bytes < won.min_memory_gb * GB) return undefined;
  const room = on.free_disk_bytes === undefined || on.free_disk_bytes >= entry.file.size_bytes + DISK_TO_SPARE;
  if (!on.has_file && !room) return undefined;
  const { file, kind, max } = entry;
  return { file, kind, max };
}
