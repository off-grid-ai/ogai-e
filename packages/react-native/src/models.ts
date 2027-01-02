import type { EngineType } from '@ogai/router';
import { files } from './files';

/** One file a model needs, pinned to a Hugging Face revision so the bytes never change under you. */
export interface ModelFile {
  url: string;
  name: string;
  bytes: number;
}

export interface CatalogModel {
  id: string;
  type: EngineType;
  /** The weights. */
  file: ModelFile;
  /** The vision projector, for models that read pictures. */
  mmproj?: ModelFile;
  /** Context tokens it loads with on a phone. */
  ctx: number;
  /** Embedding pooling, for embed models. */
  pooling?: 'mean' | 'cls' | 'last';
  license: string;
}

const hf = (repo: string, sha: string, name: string, bytes: number): ModelFile => ({
  url: `https://huggingface.co/${repo}/resolve/${sha}/${name}`,
  name,
  bytes
});

/**
 * The models `run()` knows by name. Q4_0 is the quant the Hexagon NPU runs natively and llama.cpp repacks best for ARM
 * CPUs, so a phone downloads that. Pass a file path or an https URL as `model` to run anything else.
 */
export const CATALOG: Readonly<Record<string, CatalogModel>> = {
  'qwen3-0.6b': {
    id: 'qwen3-0.6b',
    type: 'chat',
    file: hf('unsloth/Qwen3-0.6B-GGUF', '50968a4468ef4233ed78cd7c3de230dd1d61a56b', 'Qwen3-0.6B-Q4_0.gguf', 382156480),
    ctx: 4096,
    license: 'apache-2.0'
  },
  'lfm2-vl-450m': {
    id: 'lfm2-vl-450m',
    type: 'chat',
    file: hf(
      'LiquidAI/LFM2-VL-450M-GGUF',
      '7cf9679aa137039135e342aa77014f7b5f2bef73',
      'LFM2-VL-450M-Q4_0.gguf',
      219307424
    ),
    mmproj: hf(
      'LiquidAI/LFM2-VL-450M-GGUF',
      '7cf9679aa137039135e342aa77014f7b5f2bef73',
      'mmproj-LFM2-VL-450M-Q8_0.gguf',
      103890016
    ),
    ctx: 4096,
    license: 'lfm1.0'
  },
  'all-minilm-l6-v2': {
    id: 'all-minilm-l6-v2',
    type: 'embed',
    file: hf(
      'second-state/All-MiniLM-L6-v2-Embedding-GGUF',
      '544f204f2eaa2d71361ffc74d6df7170285b286a',
      'all-MiniLM-L6-v2-Q8_0.gguf',
      25008064
    ),
    ctx: 512,
    pooling: 'mean',
    license: 'apache-2.0'
  }
};

/** What `run()` loads: local paths, ready to hand to llama.rn. */
export interface ResolvedModel {
  id: string;
  path: string;
  mmprojPath?: string;
  /** The projector as it was asked for: a path or a URL. */
  mmproj?: string;
  ctx: number;
  pooling?: 'mean' | 'cls' | 'last';
  bytes: number;
}

export interface DownloadProgress {
  model: string;
  file: string;
  bytesWritten: number;
  contentLength: number;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);
const fileName = (url: string) => decodeURIComponent(url.split('?')[0].split('/').pop() || 'model.gguf');

/** Where downloaded models live: the app's documents folder, so they stay between launches and work offline. */
export function modelsDir(): string {
  return `${files().DocumentDirectoryPath}/ogai-models`;
}

/** Download a file to this path. It gets its name there only once it is whole. */
export async function downloadTo(
  path: string,
  file: { url: string; name: string; bytes?: number },
  onProgress?: (p: Pick<DownloadProgress, 'bytesWritten' | 'contentLength'>) => void
): Promise<void> {
  const f = files();
  const part = `${path}.part`;
  if (await f.exists(part)) await f.unlink(part);
  const job = f.downloadFile({
    fromUrl: file.url,
    toFile: part,
    progressInterval: 500,
    progress: ({ bytesWritten, contentLength }) => onProgress?.({ bytesWritten, contentLength })
  });
  const result = await job.promise;
  if (result.statusCode < 200 || result.statusCode >= 300) {
    await f.unlink(part).catch(() => {});
    throw new Error(`Downloading ${file.name} failed: HTTP ${result.statusCode}.`);
  }
  if (file.bytes && result.bytesWritten !== file.bytes) {
    await f.unlink(part).catch(() => {});
    throw new Error(`Downloading ${file.name} stopped at ${result.bytesWritten} of ${file.bytes} bytes.`);
  }
  await f.moveFile(part, path);
}

async function ensureFile(
  model: string,
  file: { url: string; name: string; bytes?: number },
  onProgress?: (p: DownloadProgress) => void
): Promise<string> {
  const dir = modelsDir();
  const path = `${dir}/${file.name}`;
  if (!(await files().exists(path))) {
    await files().mkdir(dir);
    await downloadTo(path, file, progress => onProgress?.({ model, file: file.name, ...progress }));
  }
  return path;
}

/**
 * The local files for a model: a catalog name ('qwen3-0.6b'), an https URL to a .gguf, or a file path. A catalog name
 * or URL downloads once and runs offline after that.
 */
export async function ensureModel(
  model: string,
  options: { mmproj?: string; onProgress?: (p: DownloadProgress) => void } = {}
): Promise<ResolvedModel> {
  const known = CATALOG[model];
  if (known) {
    const path = await ensureFile(model, known.file, options.onProgress);
    const mmprojPath = known.mmproj ? await ensureFile(model, known.mmproj, options.onProgress) : undefined;
    return {
      id: known.id,
      path,
      ctx: known.ctx,
      bytes: known.file.bytes,
      ...(mmprojPath ? { mmprojPath } : {}),
      ...(known.pooling ? { pooling: known.pooling } : {})
    };
  }
  const path = isUrl(model)
    ? await ensureFile(model, { url: model, name: fileName(model) }, options.onProgress)
    : model.replace(/^file:\/\//, '');
  const mmprojPath = options.mmproj
    ? isUrl(options.mmproj)
      ? await ensureFile(model, { url: options.mmproj, name: fileName(options.mmproj) }, options.onProgress)
      : options.mmproj
    : undefined;
  return { id: model, path, ctx: 4096, bytes: 0, ...(mmprojPath ? { mmprojPath, mmproj: options.mmproj } : {}) };
}
