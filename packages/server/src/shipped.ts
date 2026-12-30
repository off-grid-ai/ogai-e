// Files this package ships that another program opens, such as a script or a model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Written as a path: a bundler reads `new URL(..., import.meta.url)` as files to pack.
const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where another program finds a folder of this package. An app may keep the package inside an archive that only its own
 * process can look into (Electron's app.asar), so there the files are copied out, into `home`, whenever they changed.
 */
export function shippedFolder(name: string, home: string): string {
  const from = path.join(PACKAGE, name);
  if (!from.includes('.asar')) return from;
  const to = path.join(home, 'shipped', name);
  fs.mkdirSync(to, { recursive: true });
  for (const file of fs.readdirSync(from)) {
    const bytes = fs.readFileSync(path.join(from, file));
    const copy = path.join(to, file);
    if (fs.existsSync(copy) && fs.readFileSync(copy).equals(bytes)) continue;
    // Written beside it and moved, so a program never opens half a file.
    fs.writeFileSync(`${copy}.part`, bytes);
    fs.renameSync(`${copy}.part`, copy);
  }
  return to;
}
