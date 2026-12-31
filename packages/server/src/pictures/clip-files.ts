// Finished clips, kept on the disk until they are fetched. The last few stay for an hour, and all go with the server.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const KEPT = 8;
const KEPT_MS = 60 * 60_000;

interface Kept {
  file: string;
  mime: string;
  gone: NodeJS.Timeout;
}

const clips = new Map<string, Kept>();
let folder: string | undefined;

/** Keep a clip, and answer with its id. */
export function keepClip(bytes: Buffer, mime: string): string {
  if (!folder) {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-clips-'));
    process.once('exit', () => fs.rmSync(folder!, { recursive: true, force: true }));
  }
  const id = `video_${randomUUID()}`;
  const file = path.join(folder, id);
  fs.writeFileSync(file, bytes);
  clips.set(id, { file, mime, gone: setTimeout(() => forget(id), KEPT_MS).unref() });
  for (const old of [...clips.keys()].slice(0, -KEPT)) forget(old);
  return id;
}

function forget(id: string): void {
  const clip = clips.get(id);
  if (!clip) return;
  clips.delete(id);
  clearTimeout(clip.gone);
  fs.rmSync(clip.file, { force: true });
}

/** Send a kept clip. False when there is none by that id. */
export function sendClip(id: string, res: http.ServerResponse, headers: Record<string, string>): boolean {
  const clip = clips.get(id);
  if (!clip) return false;
  const file = fs.createReadStream(clip.file);
  file.once('error', () => res.destroy());
  res.writeHead(200, { ...headers, 'Content-Type': clip.mime, 'Content-Length': fs.statSync(clip.file).size });
  file.pipe(res);
  return true;
}

/** Whether a finished clip is here. */
export const hasClip = (id: string): boolean => clips.has(id);
