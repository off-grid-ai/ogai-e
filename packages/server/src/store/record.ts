// The record of which engine-store releases this computer runs, `engines/installed.json`: which one leads, the one it
// replaced, and the ones that failed here. The updater adds to it; whoever runs the engines goes back when a new one fails.
import fs from 'node:fs';
import path from 'node:path';
import {
  compareEngineOrder,
  downgradesShippedEngine,
  engineOrder,
  type EnginePlatform,
  type ShippedEnginePins
} from './engine-index.js';

interface InstalledEngine {
  version: string;
  folder: string;
  previousFolder?: string;
  /** It has answered a person here, so a later failure is not the release's fault. */
  answered?: boolean;
}

export interface InstalledEngines {
  platform: EnginePlatform;
  /** Active release per engine id, plus the one it replaced for rollback. */
  engines: Record<string, InstalledEngine>;
  /** The release of an engine that failed here. It is not installed again; a later one is. */
  failed?: Record<string, string>;
}

export const enginesRoot = (dataDir: string): string => path.join(dataDir, 'engines');
const recordPath = (root: string): string => path.join(root, 'installed.json');

export function readEngineRecord(root: string): InstalledEngines | null {
  try {
    const record = JSON.parse(fs.readFileSync(recordPath(root), 'utf8')) as Partial<InstalledEngines> | null;
    return record?.platform && record.engines && typeof record.engines === 'object'
      ? (record as InstalledEngines)
      : null;
  } catch {
    return null;
  }
}

export function writeEngineRecord(root: string, record: InstalledEngines): void {
  fs.mkdirSync(root, { recursive: true });
  const temporary = `${recordPath(root)}.partial`;
  fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temporary, recordPath(root));
}

/** The folders to search for engines, before the CUDA pack and the app's own. */
export function activeEngineRoots(
  root: string,
  record: InstalledEngines | null,
  pins: ShippedEnginePins | undefined
): string[] {
  // A machine that gained the CUDA pack keeps its earlier engine beside the CUDA one, which leads.
  const cudaFirst = ([id]: [string, unknown]): number => (id.endsWith('-cuda') ? 0 : 1);
  return Object.entries(record?.engines ?? {})
    .filter(([id, engine]) => !downgradesShippedEngine({ id, version: engine.version }, pins))
    .sort((a, b) => cudaFirst(a) - cudaFirst(b))
    .map(([, engine]) => path.join(root, engine.folder))
    .filter(folder => fs.existsSync(folder));
}

/** The recorded release an engine folder in use belongs to, unless the app came with it. */
function releaseAt(
  root: string,
  engineDir: string
): { record: InstalledEngines; id: string; engine: InstalledEngine } | null {
  const record = readEngineRecord(root);
  const folder = path.relative(root, engineDir).split(path.sep)[0];
  const found = Object.entries(record?.engines ?? {}).find(([, engine]) => engine.folder === folder);
  return record && found ? { record, id: found[0], engine: found[1] } : null;
}

/** Notes that the release in `engineDir` has answered. */
export function engineAnswered(root: string, engineDir: string): void {
  const release = releaseAt(root, engineDir);
  if (!release || release.engine.answered) return;
  release.engine.answered = true;
  writeEngineRecord(root, release.record);
}

/**
 * Goes back from the release in `engineDir`, which failed before it ever answered: to the one it replaced, else to the
 * app's own. The folders to search from now on, or null when there was nothing to go back from.
 */
export function leaveFailedEngine(
  root: string,
  engineDir: string,
  pins: ShippedEnginePins | undefined
): string[] | null {
  const release = releaseAt(root, engineDir);
  if (!release || release.engine.answered) return null;
  const { record, id, engine } = release;
  record.failed = { ...record.failed, [id]: engine.version };
  delete record.engines[id];
  const before = engine.previousFolder;
  if (before && fs.existsSync(path.join(root, before)))
    record.engines[id] = {
      version: before.slice(`${record.platform}-${id}-`.length),
      folder: before,
      answered: true
    };
  writeEngineRecord(root, record);
  return activeEngineRoots(root, record, pins);
}

const isEngineFolder = (dir: string): boolean => fs.existsSync(path.join(dir, 'engine.json'));

/** The one-core engine folder (`engine.json` names its chip and models) that the store put in one of `roots`. */
export const engineFolderIn = (roots: readonly string[]): string | undefined =>
  roots.map(root => path.join(root, 'engine')).find(isEngineFolder);

/** How new an engine folder is, from a version such as `b13740-ogai2`: the installer writes it in engine.json, the
 *  engine store in the folder's name. */
function engineAge(dir: string): number[] {
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'engine.json'), 'utf8')) as { version?: string };
  const inName = /b\d+-ogai\d+$/.exec(path.basename(path.dirname(dir)))?.[0];
  return engineOrder(version ?? inName ?? '') ?? [0];
}

/** The engine folder to run: `other` when it is newer than the one the app came with. */
export const newerEngineFolder = (shipped: string, other: string): string =>
  compareEngineOrder(engineAge(other), engineAge(shipped)) > 0 ? other : shipped;
