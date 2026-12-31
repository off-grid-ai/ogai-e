// A tiny PNG made here: a line on a plain ground, or one flat colour.
import { crc32, deflateSync } from 'node:zlib';

const SIZE = 4;

function chunk(type, body) {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const out = Buffer.alloc(named.length + 8);
  out.writeUInt32BE(body.length, 0);
  named.copy(out, 4);
  out.writeUInt32BE(crc32(named), named.length + 4);
  return out;
}

export function png(blank) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const shade = (x, y) => (x < 0 ? 0 : !blank && x === y ? 200 : 90);
  const rows = Array.from({ length: SIZE }, (_, y) => {
    const row = Buffer.alloc(1 + SIZE * 3);
    // Every other row is stored as the difference from the pixel to its left, as real pictures are.
    row[0] = y % 2;
    for (let x = 0; x < SIZE; x++) row.fill((shade(x, y) - (row[0] ? shade(x - 1, y) : 0)) & 255, 1 + x * 3, 4 + x * 3);
    return row;
  });
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
