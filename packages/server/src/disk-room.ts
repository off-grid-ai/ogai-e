// Whether a download fits on its disk: the files' real size from Hugging Face's listing, plus a small margin, against
// the free space. A size we cannot learn (offline, a private repo) never blocks a pull; the free space alone decides
// nothing, so a small model still pulls on a nearly full laptop.
import fs from 'node:fs';
import path from 'node:path';

const GB = 1024 ** 3;

/** Bytes free on the disk that holds `dir` (or its nearest existing parent). */
export function freeBytes(dir: string): number {
  let at = dir;
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  const stats = fs.statfsSync(at);
  return stats.bavail * stats.bsize;
}

/** Room to leave beyond the download: 2 GB or a tenth of it, whichever is larger. */
export function margin(bytes: number): number {
  return Math.max(2 * GB, bytes / 10);
}

/** How a size reads in a message: one decimal under 10 GB, whole GB above. */
export function size(bytes: number): string {
  if (bytes < GB) return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
  return bytes < 10 * GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / GB)} GB`;
}

interface Sibling {
  rfilename: string;
  size?: number;
}

/**
 * The bytes a checkpoint downloads, from the Hub's file listing. "org/repo:file.gguf" is that file; "org/repo:Q4_K_M"
 * is the GGUF files carrying that quant (a split model has several); "org/repo" alone is every file, skipping the
 * kinds `skip` names (vLLM skips GGUF and original weights). Undefined when the Hub does not answer.
 */
export async function checkpointBytes(
  checkpoint: string,
  skip: (file: string) => boolean = () => false,
  env: NodeJS.ProcessEnv = process.env
): Promise<number | undefined> {
  const [repo, pick] = checkpoint.split(':');
  // Only a repository's name is ever sent. A model can also be a file on this disk, whose path is nobody else's business.
  if (!repo || !/^\w[\w.-]*\/\w[\w.-]*$/.test(repo)) return undefined;
  const hub = (env.HF_ENDPOINT ?? 'https://huggingface.co').replace(/\/$/, '');
  let siblings: Sibling[];
  try {
    const res = await fetch(`${hub}/api/models/${repo}?blobs=true`, {
      headers: env.HF_TOKEN ? { authorization: `Bearer ${env.HF_TOKEN}` } : {},
      signal: AbortSignal.timeout(15_000)
    });
    if (!res.ok) return undefined;
    siblings = ((await res.json()) as { siblings?: Sibling[] }).siblings ?? [];
  } catch {
    return undefined;
  }
  const wanted = pick
    ? siblings.filter(
        s =>
          s.rfilename === pick ||
          (s.rfilename.endsWith('.gguf') && s.rfilename.toLowerCase().includes(pick.toLowerCase()))
      )
    : siblings.filter(s => !skip(s.rfilename));
  const exact = wanted.filter(s => s.rfilename === pick);
  const files = exact.length ? exact : wanted;
  if (!files.length || files.some(s => s.size === undefined)) return undefined;
  return files.reduce((sum, s) => sum + (s.size ?? 0), 0);
}

/** Why `bytes` will not fit in `dir`'s disk with the margin, or undefined when it fits (or its size is unknown). */
export function noRoom(what: string, bytes: number | undefined, dir: string, fix: string): string | undefined {
  if (bytes === undefined) return undefined;
  const free = freeBytes(dir);
  if (free >= bytes + margin(bytes)) return undefined;
  return `${what} is ${size(bytes)} and ${dir} has ${size(free)} free; it needs ${size(bytes + margin(bytes))} with room to spare. ${fix}`;
}
