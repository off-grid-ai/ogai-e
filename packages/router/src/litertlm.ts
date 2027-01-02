// What a LiteRT-LM model file says of itself. Pure, like the GGUF reader: it takes the file's first bytes.

const MAGIC = 'LITERTLM';
/** The fixed part: magic, three version numbers, padding, then where the header ends. */
const FIXED_BYTES = 32;
const HEADER_END_AT = 24;

/** How many leading bytes to read: a header is a list of the file's parts, about 1 KB in the models we ship. */
export const LITERTLM_HEADER_BYTES = 64 * 1024;

/** Whether the model takes pictures: true when the file holds a vision encoder, false when it names its parts and
 *  none is one. Undefined when the bytes don't settle it: another kind of file, a header cut short, or parts
 *  without names, which the engine accepts too. Then ask the person. */
export function litertlmReadsPictures(start: Uint8Array): boolean | undefined {
  const text = (from: number, to: number): string => new TextDecoder().decode(start.subarray(from, to));
  if (start.length < FIXED_BYTES || text(0, MAGIC.length) !== MAGIC) return undefined;
  const end = Number(new DataView(start.buffer, start.byteOffset, start.byteLength).getBigUint64(HEADER_END_AT, true));
  const parts = text(FIXED_BYTES, Math.min(end, LITERTLM_HEADER_BYTES)).toLowerCase();
  if (parts.includes('tf_lite_vision_encoder')) return true;
  const whole = end <= Math.min(start.length, LITERTLM_HEADER_BYTES);
  return whole && parts.includes('tf_lite_prefill_decode') ? false : undefined;
}
