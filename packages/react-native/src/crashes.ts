import { Platform } from 'react-native';
import { filesIfInstalled, type Fs } from './files';

/**
 * What the app was loading when it died, so it is not loaded the same way again. A graphics driver can abort the
 * whole app, which no fallback catches, and a phone short of memory stops an app that copies a big model into it.
 *
 * A load is written down before the engine starts and crossed out when the engine returns. One that an earlier start of
 * the app left behind is what killed it. Android only: an iPhone loads on one chip, from the file.
 */

/** What a load was trying: a chip, or a copy of the whole model in memory on the CPU. */
export type CrashCause = 'hexagon' | 'opencl' | 'vulkan' | 'copy';

interface Load {
  model: string;
  on: CrashCause;
}
interface Remembered {
  loading: (Load & { launch: string })[];
  crashed: Load[];
}

/** This start of the app: a load it wrote down itself is still running, not a death. */
const LAUNCH = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const NOTHING: Remembered = { loading: [], crashed: [] };
const same = (a: Load, b: Load): boolean => a.model === b.model && a.on === b.on;
const without = <T extends Load>(list: T[], load: Load): T[] => list.filter(item => !same(item, load));

const place = (fs: Fs): { dir: string; path: string } => {
  const dir = `${fs.DocumentDirectoryPath}/ogai`;
  return { dir, path: `${dir}/load-crashes.json` };
};

async function read(fs: Fs): Promise<Remembered> {
  try {
    const said = JSON.parse(await fs.readFile(place(fs).path, 'utf8')) as Partial<Remembered>;
    return { loading: said.loading ?? [], crashed: said.crashed ?? [] };
  } catch {
    return NOTHING;
  }
}

/** A full disk must never fail a load, so a write that fails is let go. What was there stays, deaths included. */
async function write(fs: Fs, next: Remembered): Promise<void> {
  const { dir, path } = place(fs);
  try {
    if (!(await fs.exists(dir))) await fs.mkdir(dir);
    await fs.writeFile(path, JSON.stringify(next), 'utf8');
  } catch {
    // Read again next time.
  }
}

/** One change at a time: two models can load at once. */
let changes: Promise<unknown> = Promise.resolve();

/** Change what is remembered, and say what it was before, with the loads an earlier start died in counted as crashes. */
function change(to: (now: Remembered) => Remembered): Promise<Remembered> {
  const turn = changes.then(async () => {
    const fs = Platform.OS === 'android' ? filesIfInstalled() : undefined;
    if (!fs) return NOTHING;
    const found = await read(fs);
    const dead = found.loading.filter(load => load.launch !== LAUNCH).map(({ model, on }) => ({ model, on }));
    const now: Remembered = {
      loading: found.loading.filter(load => load.launch === LAUNCH),
      crashed: dead.reduce((list, load) => [...without(list, load), load], found.crashed)
    };
    const next = to(now);
    if (dead.length || next !== now) await write(fs, next);
    return now;
  });
  changes = turn.catch(() => {});
  return turn;
}

/** Do a load that could take the app down with it. */
export async function guarded<T>(model: string, on: CrashCause | undefined, load: () => Promise<T>): Promise<T> {
  if (!on) return load();
  const now = { model, on };
  await change(was => ({ ...was, loading: [...without(was.loading, now), { ...now, launch: LAUNCH }] }));
  try {
    return await load();
  } finally {
    await change(was => ({ ...was, loading: without(was.loading, now) }));
  }
}

/** How this model has closed the app before: the chips it was loading on, and 'copy' when memory ran out. */
export async function crashesOf(model: string): Promise<CrashCause[]> {
  const { crashed } = await change(now => now);
  return crashed.filter(load => load.model === model).map(load => load.on);
}

/** This model took the app down there, seen by the app itself. It is kept off from now on. */
export async function rememberCrash(model: string, on: CrashCause): Promise<void> {
  await change(now => ({ ...now, crashed: [...without(now.crashed, { model, on }), { model, on }] }));
}

/** Give these chips another try, with every model. True when a model had crashed on one. */
export async function forgetCrashes(on: readonly CrashCause[]): Promise<boolean> {
  const { crashed } = await change(now =>
    now.crashed.some(load => on.includes(load.on))
      ? { ...now, crashed: now.crashed.filter(load => !on.includes(load.on)) }
      : now
  );
  return crashed.some(load => on.includes(load.on));
}
