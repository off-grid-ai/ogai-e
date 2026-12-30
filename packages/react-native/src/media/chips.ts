import type { EngineDevice, EngineRuntime } from '@ogai/router';
import { snapdragonNumber, type PhoneIdentity } from '../chips';

/** The chips a phone makes pictures on, where the router's list is wider than what was tried. */

/** An iPhone reports a little under the memory it is sold with: 8 GB reads as about 7.4. */
const ROOM_FOR_GPU_BYTES = 7 * 2 ** 30;

/**
 * From iOS 26 the Neural Engine fails to load these picture models on an 8 GB iPhone, so the GPU is the only way. On a
 * 6 GB one the GPU's buffers do not fit, and the Neural Engine, slower but far smaller in memory, is. Before iOS 26 the
 * Neural Engine is both quick and small.
 */
const appleChip = ({ osVersion, totalMemoryBytes = 0 }: PhoneIdentity): EngineDevice =>
  Number.parseInt(osVersion ?? '', 10) >= 26 && totalMemoryBytes >= ROOM_FOR_GPU_BYTES ? 'metal' : 'ane';

export function pictureChips(
  runtime: EngineRuntime,
  devices: readonly EngineDevice[],
  identity: PhoneIdentity,
  /** The phone has a Qualcomm GPU the engine can use. */
  adreno: boolean
): EngineDevice[] {
  if (runtime === 'coreml') return devices.filter(device => device === appleChip(identity));
  // On an Adreno 735 a step takes 3.5 s on the GPU and 15.6 s on the CPU. No other phone GPU has been tried.
  if (runtime === 'mnn') return devices.filter(device => device !== 'opencl' || adreno);
  return [...devices];
}

/** Picture models made for Qualcomm's NPU run on any Snapdragon, also one whose NPU gets text models wrong. */
export const runsQualcommPictures = (identity: PhoneIdentity): boolean =>
  identity.os === 'android' && snapdragonNumber(identity.socModel) !== undefined;
