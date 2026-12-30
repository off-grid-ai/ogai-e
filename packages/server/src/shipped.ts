// Files this package ships beside its code: scripts, models, voices. The one-file program (scripts/build-binary.mjs)
// carries them inside itself, as assets of Node.js's single executable applications.
import fs from 'node:fs';
import path from 'node:path';
import type * as Sea from 'node:sea';
import { fileURLToPath } from 'node:url';

const sea = process.getBuiltinModule('node:sea') as Pick<typeof Sea, 'isSea' | 'getAsset'> | undefined;
const oneFile = sea?.isSea() ? sea : undefined;
// Written as a path: a bundler reads `new URL(..., import.meta.url)` as files to pack.
const PACKAGE = oneFile ? '' : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** One shipped file, named from the package's folder with `/`. Throws where there is none. */
export function shippedFile(name: string): Buffer {
  return oneFile ? Buffer.from(oneFile.getAsset(name)) : fs.readFileSync(path.join(PACKAGE, name));
}

/** The names in a shipped folder. */
function shippedNames(folder: string): string[] {
  if (!oneFile) return fs.readdirSync(path.join(PACKAGE, folder));
  const all = JSON.parse(oneFile.getAsset('shipped.json', 'utf8')) as string[];
  return all.filter(name => name.startsWith(`${folder}/`)).map(name => name.slice(folder.length + 1));
}

/**
 * Where another program finds a folder of this package. An app may keep the package inside an archive that only its own
 * process can look into (Electron's app.asar), and the one-file program has no folder at all, so there the files are
 * copied out, into `home`, whenever they changed.
 */
export function shippedFolder(folder: string, home: string): string {
  if (!oneFile && !PACKAGE.includes('.asar')) return path.join(PACKAGE, folder);
  const to = path.join(home, 'shipped', folder);
  for (const name of shippedNames(folder)) {
    const bytes = shippedFile(`${folder}/${name}`);
    const copy = path.join(to, name);
    if (fs.existsSync(copy) && fs.readFileSync(copy).equals(bytes)) continue;
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    // Written beside it and moved, so a program never opens half a file.
    fs.writeFileSync(`${copy}.part`, bytes);
    fs.renameSync(`${copy}.part`, copy);
  }
  return to;
}
