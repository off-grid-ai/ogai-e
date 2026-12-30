// An ONNX model run as it is: named tensors in, named tensors out. For models with no route of their own on the ONNX
// engine, which takes them at `POST /run` as bytes: the header's length (4 bytes, little-endian), a JSON header that
// names each tensor, then the numbers of each in that order. The answer comes back the same way.
import { ask, type LemonadeHost } from './lemonade-run.js';

const ARRAYS = {
  float32: Float32Array,
  int64: BigInt64Array,
  int32: Int32Array,
  uint8: Uint8Array,
  bool: Uint8Array
} as const;

export type TensorType = keyof typeof ARRAYS;

export interface Tensor {
  name: string;
  type: TensorType;
  dims: number[];
  data: InstanceType<(typeof ARRAYS)[TensorType]>;
}

export function packTensors(tensors: Tensor[]): Buffer {
  const header = Buffer.from(
    JSON.stringify({ tensors: tensors.map(({ name, type, dims }) => ({ name, type, dims })) })
  );
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const numbers = tensors.map(({ data }) => Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  return Buffer.concat([length, header, ...numbers]);
}

export function unpackTensors(bytes: Buffer): Tensor[] {
  const start = 4 + bytes.readUInt32LE(0);
  const { tensors } = JSON.parse(bytes.toString('utf8', 4, start)) as { tensors: Omit<Tensor, 'data'>[] };
  let at = start;
  return tensors.map(({ name, type, dims }) => {
    const Numbers = ARRAYS[type];
    const size = dims.reduce((all, side) => all * side, 1) * Numbers.BYTES_PER_ELEMENT;
    if (at + size > bytes.length) throw new Error(`The engine's answer stops in the middle of "${name}".`);
    // Copied, because numbers have to start on their own boundary and these start wherever the header ended.
    const own = new Uint8Array(bytes.subarray(at, at + size));
    at += size;
    return { name, type, dims, data: new Numbers(own.buffer) };
  });
}

/** Runs the model this engine holds once. */
export async function runTensors(engine: LemonadeHost, tensors: Tensor[], signal?: AbortSignal): Promise<Tensor[]> {
  const reply = await ask(engine, '/run', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(packTensors(tensors)),
    signal
  });
  const bytes = Buffer.from(await reply.arrayBuffer());
  if (reply.ok) return unpackTensors(bytes);
  const { error } = JSON.parse(bytes.toString('utf8') || '{}') as { error?: string };
  throw new Error(error ?? `The ONNX engine answered ${reply.status}.`);
}
