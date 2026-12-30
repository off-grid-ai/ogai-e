import { loadLlamaModelInfo } from '@ogai/llama.rn';
import { Platform } from 'react-native';

/**
 * GGUF `general.file_type` values whose weights llama.cpp repacks for ARM CPUs (ggml-cpu/repack.cpp): Q4_0, Q8_0, Q2_K,
 * Q4_K_S/M, Q5_K_S/M, Q6_K, IQ4_NL, MXFP4, PTQ1_0.
 */
const REPACKED: ReadonlySet<number> = new Set([2, 7, 10, 14, 15, 16, 17, 18, 25, 38, 143]);

const fileTypes = new Map<string, Promise<number>>();
/** The main kind of number a .gguf file holds, as its header says. A file does not change under its path. */
function fileTypeOf(path: string): Promise<number> {
  let type = fileTypes.get(path);
  if (!type) {
    type = loadLlamaModelInfo(path).then(
      header => Number((header as Record<string, unknown>)['general.file_type'] ?? Number.NaN),
      () => Number.NaN
    );
    fileTypes.set(path, type);
  }
  return type;
}

/**
 * Whether loading copies the whole model into memory: an Android CPU repacks these weights, whether or not the file is
 * mapped. The system then counts all of it against the app.
 */
export async function copiesWeights(path: string): Promise<boolean> {
  return Platform.OS === 'android' && REPACKED.has(await fileTypeOf(path));
}
