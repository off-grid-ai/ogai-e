import { socVendor, type PhoneIdentity } from '../chips';

/**
 * Whether stable-diffusion.cpp draws on the processor alone here: on every Qualcomm phone, where Vulkan crashes in the
 * picture network (VideoRuntime.hpp, `imageCpu`).
 */
export const sdPicturesOnCpu = (identity: PhoneIdentity): boolean =>
  identity.os === 'android' && socVendor(identity) === 'qualcomm';

const GB = 1024 ** 3;
/**
 * Measured on a OnePlus (SM8635) with RealVisXL Lightning Q4, a 2.67 GB pack, at 512 px and 10 steps (27 Oct 2026): 95 s
 * to load and read the prompt, 117 s a step and 5 minutes to decode, 26 minutes in all.
 */
const LOAD_SECONDS = 95;
const DECODE_SECONDS = 300;
const STEP_SECONDS_PER_GB = 117 / 2.67;

/**
 * About how many minutes one picture takes on the processor. The measured run was guided, which runs the network twice
 * a step; one without guidance (1 or less) runs it once.
 */
export function sdCpuPictureMinutes(packBytes: number, steps: number, guidance: number): number {
  const step = STEP_SECONDS_PER_GB * (packBytes / GB) * (guidance > 1 ? 1 : 0.5);
  return Math.max(1, Math.round((LOAD_SECONDS + DECODE_SECONDS + steps * step) / 60));
}
