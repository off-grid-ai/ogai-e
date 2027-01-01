// A form upload whose file goes to the disk as it arrives, so a long video never sits in memory.
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/** A file a caller sent, on this disk. Only the server makes one, so no request can name a path of its own. */
export class Upload {
  constructor(
    readonly path: string,
    readonly filename: string
  ) {}
}

export interface Form {
  fields: Record<string, string>;
  file?: Upload;
}

/** A long film. Past it a caller on the network could fill the disk. */
export const MOST_UPLOAD_BYTES = 8 * 1024 ** 3;

/** A folder for one request's files, which can be someone's voice. It is gone before the reply ends, so nobody who has
 *  the answer can still find it, and once the connection closes for a caller who left early. */
export async function workFolder(res: http.ServerResponse): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ogai-e-speech-'));
  const clear = (): void => {
    fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  };
  if (res.closed) {
    clear();
    return dir;
  }
  res.once('close', clear);
  const end = res.end.bind(res) as (...args: unknown[]) => http.ServerResponse;
  res.end = (...args: unknown[]) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A program still has the file open. It goes when the connection closes.
    }
    return end(...args);
  };
  return dir;
}

/** The words beside the file, and a part's own headers. */
const MOST_FIELD_BYTES = 1024 * 1024;
const LINE = '\r\n';

const refuse = (message: string, status = 400): Error => Object.assign(new Error(message), { status });

/** Where a part's bytes go while they arrive. */
interface Sink {
  write(bytes: Buffer): Promise<void> | void;
  end(): Promise<void> | void;
}

const NOWHERE: Sink = { write: () => {}, end: () => {} };

/** Reads the form. The file is written into `dir`, which the caller owns. */
export async function receiveForm(
  body: AsyncIterable<Buffer>,
  contentType: string,
  dir: string,
  mostBytes: number
): Promise<Form> {
  const [, quoted, bare] = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType) ?? [];
  const boundary = quoted ?? bare;
  if (!boundary) throw refuse('The body is not multipart/form-data.');
  const mark = Buffer.from(`${LINE}--${boundary}`);
  const form: Form = { fields: {} };
  let words = 0;

  const sinkFor = async (headers: string): Promise<Sink> => {
    const name = /\bname="([^"]*)"/i.exec(headers)?.[1];
    if (name === 'file' && !form.file) {
      const filename = /\bfilename="([^"]*)"/i.exec(headers)?.[1] ?? 'audio.wav';
      // Only a plain ending is taken from the caller's name. It tells ffmpeg the format.
      const place = path.join(dir, `upload${/\.[a-z0-9]{1,8}$/i.exec(filename)?.[0] ?? ''}`);
      const file = await fs.promises.open(place, 'w');
      form.file = new Upload(place, filename);
      return {
        write: bytes => file.writeFile(bytes),
        end: () => file.close()
      };
    }
    if (!name) return NOWHERE;
    const chunks: Buffer[] = [];
    return {
      write: bytes => {
        words += bytes.length;
        if (words > MOST_FIELD_BYTES) throw refuse(`"${name}" is too long. Send the recording in "file".`, 413);
        chunks.push(Buffer.from(bytes));
      },
      end: () => {
        form.fields[name] = Buffer.concat(chunks).toString('utf8');
      }
    };
  };

  // What comes before the first boundary belongs to no part. The line break makes that boundary look like the others.
  let sink: Sink | undefined = NOWHERE;
  let held: Buffer = Buffer.from(LINE);
  let size = 0;
  let whole = false;
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > mostBytes) throw refuse(`Upload over ${mostBytes} bytes.`, 413);
      if (whole) continue;
      held = held.length ? Buffer.concat([held, chunk]) : chunk;
      for (;;) {
        if (sink) {
          const at = held.indexOf(mark);
          // A boundary may be cut in two by the end of this chunk, so that much is held back.
          const sure = at >= 0 ? at : Math.max(0, held.length - mark.length);
          if (sure) await sink.write(held.subarray(0, sure));
          held = held.subarray(sure);
          if (at < 0) break;
          held = held.subarray(mark.length);
          await sink.end();
          sink = undefined;
        }
        whole = held.toString('latin1', 0, 2) === '--';
        if (whole) break;
        const head = held.indexOf(LINE + LINE);
        if (head < 0) {
          if (held.length > MOST_FIELD_BYTES) throw refuse('The form is damaged.');
          break;
        }
        sink = await sinkFor(held.toString('utf8', 0, head));
        held = held.subarray(head + 4);
      }
    }
  } finally {
    await sink?.end();
  }
  if (!whole) throw refuse('The upload ended before it was complete.');
  return form;
}
