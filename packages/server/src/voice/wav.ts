// The parts a voice spoke, as one WAV.

interface Sound {
  /** Channels, rate and bits: the `fmt ` part, as it was. */
  format: Buffer;
  samples: Buffer;
}

function soundIn(wav: Buffer): Sound {
  let format: Buffer | undefined;
  for (let at = 12; at + 8 <= wav.length;) {
    const name = wav.toString('latin1', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (name === 'fmt ') format = wav.subarray(at + 8, at + 8 + size);
    // An engine that streams does not know the size yet, and writes a very large one.
    if (name === 'data' && format)
      return { format, samples: wav.subarray(at + 8, Math.min(wav.length, at + 8 + size)) };
    at += 8 + size + (size % 2);
  }
  throw new Error('The voice engine sent something that is not a WAV file.');
}

/** Whether there is anything to hear in it. */
export const isSilent = (wav: Buffer): boolean => !soundIn(wav).samples.some(Boolean);

/** One channel of samples from -1 to 1, as 16-bit sound. */
export function wavFrom(samples: Float32Array, rate: number): Buffer {
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(2 * rate, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);
  // A number that is not one becomes silence.
  const loud = Int16Array.from(samples, sample => Math.round(Math.max(-1, Math.min(1, sample || 0)) * 32_767));
  return wavOf(format, Buffer.from(loud.buffer));
}

export function joinWavs(wavs: Buffer[]): Buffer {
  if (wavs.length === 1) return wavs[0];
  const sounds = wavs.map(soundIn);
  const { format } = sounds[0];
  if (sounds.some(sound => !sound.format.equals(format)))
    throw new Error('The parts of this speech do not fit together.');
  return wavOf(format, Buffer.concat(sounds.map(sound => sound.samples)));
}

function wavOf(format: Buffer, samples: Buffer): Buffer {
  const head = Buffer.alloc(20);
  head.write('RIFF', 0);
  head.writeUInt32LE(20 + format.length + samples.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(format.length, 16);
  const data = Buffer.alloc(8);
  data.write('data', 0);
  data.writeUInt32LE(samples.length, 4);
  return Buffer.concat([head, format, data, samples]);
}
