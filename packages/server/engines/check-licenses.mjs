#!/usr/bin/env node
// Refuses an engine pack that has a program, a library or a model without its licence beside it.
//
//   node packages/server/engines/check-licenses.mjs <engine folder>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Folders whose licence is in the pack's own licenses/, since several of them share it. */
const SHARED = {
  llama: 'llama.cpp.txt',
  core: 'llama.cpp.txt',
  sd: 'stable-diffusion.cpp.txt',
  whisper: 'whisper.cpp.txt',
  'espeak-ng': 'espeak-ng.txt',
  'cuda-runtime': 'nvidia-cuda.txt',
  'onnx-cuda': 'nvidia-cuda.txt'
};
const MODEL = /\.(onnx|gguf|pte|tflite|litertlm|safetensors|mlmodelc)$/i;

const filled = file => fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size > 0;
const list = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);

/** A LICENSE or COPYING file in the folder itself, or a licenses/ folder with something in it. */
function carriesLicence(dir) {
  return list(dir).some(entry =>
    entry.isDirectory()
      ? entry.name === 'licenses' && list(path.join(dir, entry.name)).some(e => filled(path.join(dir, entry.name, e.name)))
      : /^(licen[cs]e|copying)/i.test(entry.name) && filled(path.join(dir, entry.name))
  );
}

/** Folders below a program's own that hold a model: it is somebody else's work, with a licence of its own. */
function modelFolders(dir) {
  return list(dir)
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      const inside = path.join(dir, entry.name);
      const own = list(inside).some(e => MODEL.test(e.name)) ? [inside] : [];
      return [...own, ...modelFolders(inside)];
    });
}

/** What in this engine folder has no licence, as paths inside it. */
export function unlicensed(engine) {
  const missing = [];
  for (const { name } of list(path.join(engine, 'bin'))) {
    const dir = path.join(engine, 'bin', name);
    const shared = SHARED[name] ?? SHARED[name.replace(/-(cpu|cuda|vulkan|metal)$/, '')];
    const covered = carriesLicence(dir) || (shared && filled(path.join(engine, 'licenses', shared)));
    if (!covered) missing.push(`bin/${name}`);
    for (const models of modelFolders(dir))
      if (!carriesLicence(models)) missing.push(path.relative(engine, models).split(path.sep).join('/'));
  }
  if (!filled(path.join(engine, 'licenses', 'lemonade.txt'))) missing.push('lemond');
  const named = filled(path.join(engine, 'licenses', 'models.txt'))
    ? fs.readFileSync(path.join(engine, 'licenses', 'models.txt'), 'utf8').toLowerCase()
    : '';
  for (const { name } of list(path.join(engine, 'models'))) {
    // kokoro-82m-f16.gguf is listed as .../Kokoro-82M: the file's name without its number format.
    const model = name.toLowerCase().replace(/^mmproj-/, '').replace(/-(f16|f32|q\w+)?\.\w+$/, '');
    if (!named.includes(model)) missing.push(`models/${name}`);
  }
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = unlicensed(process.argv[2]);
  if (missing.length) {
    console.error(`NO LICENCE for ${missing.join(', ')}`);
    process.exit(1);
  }
}
