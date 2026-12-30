// Some graphics drivers draw one flat colour and call it done. This finds such a picture.
import { inflateSync } from 'node:zlib';

const SIGNATURE_BYTES = 8;
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Whether every pixel of a PNG is the same. False for one this can't read: it is only ever used to try again. */
export function isBlank(png: Buffer): boolean {
  let at = SIGNATURE_BYTES;
  let width = 0;
  let channels = 0;
  const data: Buffer[] = [];
  while (at + 8 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      channels = body[8] === 8 && body[12] === 0 ? (CHANNELS[body[9]] ?? 0) : 0;
    } else if (type === 'IDAT') data.push(body);
    at += 12 + length;
  }
  if (!channels || !data.length) return false;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(data));
  } catch {
    return false;
  }
  const stride = width * channels;
  let above: Buffer = Buffer.alloc(stride);
  let first: Buffer | undefined;
  for (let start = 0; start + stride < raw.length; start += stride + 1) {
    const row = unfilter(raw[start], raw.subarray(start + 1, start + 1 + stride), above, channels);
    first ??= Buffer.from(row.subarray(0, channels));
    for (let i = 0; i < stride; i++) if (row[i] !== first[i % channels]) return false;
    above = row;
  }
  return first !== undefined;
}

/** A row as it was before PNG stored it as differences from its neighbours. */
function unfilter(filter: number, stored: Buffer, above: Buffer, channels: number): Buffer {
  const row = Buffer.from(stored);
  for (let i = 0; i < row.length; i++) {
    const left = i >= channels ? row[i - channels] : 0;
    const up = above[i];
    const corner = i >= channels ? above[i - channels] : 0;
    row[i] = (row[i] + [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]) & 255;
  }
  return row;
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}
