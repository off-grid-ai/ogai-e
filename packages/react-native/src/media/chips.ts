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
export const applePictureChip = ({
  osVersion,
  totalMemoryBytes = 0
}: Pick<PhoneIdentity, 'osVersion' | 'totalMemoryBytes'>): 'metal' | 'ane' =>
  Number.parseInt(osVersion ?? '', 10) >= 26 && totalMemoryBytes >= ROOM_FOR_GPU_BYTES ? 'metal' : 'ane';

export function pictureChips(
  runtime: EngineRuntime,
  devices: readonly EngineDevice[],
  identity: PhoneIdentity,
  /** The phone has a Qualcomm GPU the engine can use. */
  adreno: boolean
): EngineDevice[] {
  if (runtime === 'coreml') return devices.filter(device => device === applePictureChip(identity));
  // On an Adreno 735 a step takes 3.5 s on the GPU and 15.6 s on the CPU. No other phone GPU has been tried.
  if (runtime === 'mnn') return devices.filter(device => device !== 'opencl' || adreno);
  return [...devices];
}

/** Which build of a Qualcomm picture model a Snapdragon takes, as Local Dream's app picks it (getChipsetSuffix). */
export type QualcommPictureBuild = '8gen2' | '8gen1' | 'min';
const BUILD_8GEN2 = new Set([8550, 8650, 8735, 8750, 8845, 8850]);
const BUILD_8GEN1 = new Set([8450, 8475]);

/**
 * Snapdragons whose NPU cannot draw at all: Qualcomm's libraries (2.39) start at Hexagon v68, and so does Local Dream.
 * On a Galaxy S20 FE (8250) and a OnePlus Nord CE 2 Lite (6375) the engine stops with "Unsupported SnapdragonModel by
 * HTP backend" (29 Dec 2026). The others are older than v68 in Qualcomm's "Supported Snapdragon devices" table
 * (docs.qualcomm.com, 80-63442-10) or LiteRT's supported_soc.csv; Qualcomm lists no Hexagon version for 4450. A chip in
 * neither list keeps its models.
 */
const NPU_TOO_OLD = new Set([8250, 8150, 7250, 7225, 7150, 7125, 6375, 6350, 6225, 6150, 6125, 6115, 4450, 4350, 4250]);

/** The build for this chip ('SM8650-AB'), or undefined when its NPU cannot draw. */
export function qualcommPictureBuild(socModel: string | undefined): QualcommPictureBuild | undefined {
  const chip = snapdragonNumber(socModel);
  if (chip === undefined || NPU_TOO_OLD.has(chip)) return undefined;
  if (BUILD_8GEN2.has(chip)) return '8gen2';
  return BUILD_8GEN1.has(chip) ? '8gen1' : 'min';
}

/** Also a Snapdragon whose NPU gets text models wrong draws, unless its NPU is too old. */
export const runsQualcommPictures = (identity: PhoneIdentity): boolean =>
  identity.os === 'android' && qualcommPictureBuild(identity.socModel) !== undefined;

/**
 * Where a clip is drawn (WanOpenCl.hpp). Wan goes through OpenCL on an Adreno, through Vulkan on an Exynos, and on the
 * processor of any other Android phone, where Vulkan is slower or crashes. `hasOpenCl`: chat may use the phone's GPU.
 */
export function clipChip(
  model: string,
  { os, socModel = '' }: Pick<PhoneIdentity, 'os' | 'socModel'>,
  hasOpenCl: boolean
): 'metal' | 'opencl' | 'vulkan' | 'cpu' {
  if (os === 'ios') return 'metal';
  if (!/wan/i.test(model)) return 'vulkan';
  // A Snapdragon whose GPU chat may not use (Adreno 730) still draws clips on it.
  if (hasOpenCl || /^sm\d/i.test(socModel)) return 'opencl';
  return /^(s5e|exynos)/i.test(socModel) ? 'vulkan' : 'cpu';
}
