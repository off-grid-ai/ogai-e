import type { PhoneIdentity } from '../chips';

/** How long whole clips took on Android phones (Firebase Test Lab, 28 Dec 2026). */

type Chip = Pick<PhoneIdentity, 'os' | 'socModel'>;

/** 'turbo': a 4-step Turbo clip takes 10 to 23 minutes, and a 20-step Wan 2.1 clip about an hour, or Android kills it.
 *  'all': both take 5 to 16. */
const SNAPDRAGONS: Readonly<Record<string, 'turbo' | 'all'>> = {
  SM6475: 'turbo', // Adreno 710
  SM8550: 'turbo', // Adreno 740
  SM8635: 'turbo', // Adreno 735
  SM8650: 'turbo', // Adreno 750
  SM8750: 'all' // Adreno 830
};
/** Tensor, Dimensity and Exynos: on the six timed, Turbo took 17 to 34 minutes and no Wan 2.1 clip ended in 42. */
const OTHERS = /^(tensor|mt\d|s5e|exynos)/i;

/** Which clips end in a time worth waiting for, or undefined on a chip nobody timed. */
export function clipsInTime({ os, socModel = '' }: Chip): 'turbo' | 'all' | undefined {
  if (os !== 'android') return undefined;
  return OTHERS.test(socModel) ? 'turbo' : SNAPDRAGONS[socModel.split('-')[0].toUpperCase()];
}

/** Minutes one whole Turbo clip took at its recommended 960x544, 17 frames and 4 steps. */
const TURBO_MINUTES: readonly (readonly [RegExp, number])[] = [
  [/^SM8750/i, 6],
  [/^SM8635/i, 10],
  [/^SM8650/i, 16],
  [/^SM8550/i, 18],
  [/^SM6475/i, 23],
  [/^Tensor G5/i, 14],
  [/^Tensor G4/i, 20],
  [/^s5e8845/i, 17]
];

const pictureData = (width: number, height: number, frames: number): number => width * height * ((frames - 1) / 4 + 1);

/**
 * About how many minutes a Turbo clip takes here, or undefined on a chip that was not timed. Drawing is about three
 * quarters of a clip, and grows faster than the clip: on a OnePlus Nord 5 a step of 121 frames, 6.2 times the picture
 * data of 17, took 16 times as long (28 Dec 2026), a power of 1.5.
 */
export function turboClipMinutes(
  clip: { width: number; height: number; frames: number; steps: number },
  { os, socModel = '' }: Chip
): number | undefined {
  const minutes = os === 'android' ? TURBO_MINUTES.find(([name]) => name.test(socModel))?.[1] : undefined;
  if (!minutes) return undefined;
  const size = pictureData(clip.width, clip.height, clip.frames) / pictureData(960, 544, 17);
  return minutes * (0.25 + 0.75 * size ** 1.5 * (clip.steps / 4));
}
