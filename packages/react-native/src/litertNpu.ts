/**
 * Which .litertlm file runs on which phone. A file compiled for a vendor's NPU (Google Tensor) runs on that chip's
 * NPU and nowhere else; every other file runs on the GPU or CPU. A new vendor is one row in LITERT_NPU_CHIPS.
 */

/** The LiteRT-LM this package carries, as its Gradle file and podspec name it. A model can ask for a newer one. */
export const LITERT_LM_VERSION = '0.21.0';

/** Lowercase letters and digits only: "Tensor G5" is "tensorg5". */
export const squashSoc = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface LiteRtNpuChip {
  vendor: 'google-tensor';
  /** Squashed chip names whose NPU this vendor's files target. */
  socs: readonly string[];
  /** Finds a file's target chip in its name. */
  filePattern: RegExp;
  socOfMatch: (match: RegExpExecArray) => string;
}

export const LITERT_NPU_CHIPS: readonly LiteRtNpuChip[] = [
  {
    vendor: 'google-tensor',
    socs: ['tensorg3', 'tensorg4', 'tensorg5', 'tensorg6'],
    // Google: gemma-4-E2B-it_Google_Tensor_G5.litertlm; community: Gemma3-1B-IT_w4a16_int8kv_aot_ekv4096_G5.litertlm
    filePattern: /(?:tensor_?|_aot_ekv\d+_)g(\d+)\.litertlm$/i,
    socOfMatch: match => `tensorg${match[1]}`
  }
];

/** The chip a file was compiled for, or null when it runs on any phone. */
export function liteRtNpuSocOf(fileName: string): string | null {
  for (const chip of LITERT_NPU_CHIPS) {
    const match = chip.filePattern.exec(fileName);
    if (match) return chip.socOfMatch(match);
  }
  return null;
}

/** This phone's NPU for LiteRT, as its own checks found it. */
export interface LiteRtNpu {
  /** The chip as Android names it, any spelling. */
  soc: string | null;
  usable: boolean;
  /** The check's code for why it can't be used ("npu_driver_too_old"). */
  reason?: string | null;
  /** The NPU driver's version ("0.14.0"), when the phone said. */
  driver?: string | null;
}

/** The oldest NPU driver the Pixel 10 and 11 files and their fast mode need. */
const TENSOR_MIN_NPU_DRIVER = '0.18';

/** Why a phone that has this NPU can't use it, when an update could change that. */
export function liteRtNpuDriverSentence(npu: LiteRtNpu): string | undefined {
  if (npu.usable) return undefined;
  if (npu.reason === 'npu_driver_too_old')
    return `This phone's NPU driver is too old (${npu.driver ?? 'unknown'}, needs ${TENSOR_MIN_NPU_DRIVER}). A system update brings the new one.`;
  if (npu.reason === 'npu_driver_unknown') return "This phone's NPU driver did not say which version it is.";
  return undefined;
}

/** Why this file can't run on this phone, or undefined when it can. */
export function liteRtRefusal(fileName: string, npu: LiteRtNpu | undefined): string | undefined {
  const target = liteRtNpuSocOf(fileName);
  if (target === null) return undefined;
  const mine = !!npu?.soc && squashSoc(npu.soc) === target;
  if (mine && npu.usable) return undefined;
  // An old driver is named only for a file made for this phone's own chip: an update would not help another chip's.
  const driver = mine ? liteRtNpuDriverSentence(npu) : undefined;
  return driver
    ? `This model runs only on the NPU. ${driver}`
    : "This model runs only on an NPU this phone can't use. Pick another model.";
}
