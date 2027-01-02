import { NativeModules, Platform } from 'react-native';
import { initLlama, installJsi, type LlamaContext } from '@ogai/llama.rn';
import { llamaLoadFor } from '../chips';
import { files } from '../files';
import { llamaBuild, setPackBuild } from './build';
import { choosePack, ENGINE_PACK_SOURCE, packId, verifyManifest, type EnginePack } from './manifest';

/**
 * Android engine packs: a newer llama.cpp reaches the phone without an app update. iOS cannot load downloaded native
 * code, so there the bundled engine is the only one and this does nothing.
 *
 *  1. check: fetch the signed manifest, pick the newest pack for this app build, download it, check the zip's sha256,
 *     and hand it to the native store, which checks every file's sha256 and puts it on trial for the next launch.
 *  2. next launch: EnginePacks.apply() in Application.onCreate loads the pack (llama.rn falls back to the bundled engine
 *     itself when it fails to load). Here a test prompt runs. It passes: the pack is the engine. It fails: it is rejected
 *     and the app relaunches on the bundled engine. A pack that crashes the app before its test is dropped by the native
 *     store after two launches.
 */

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const TEST_PROMPT = 'The capital of France is';
const TEST_CONTEXT = 256;
const TEST_TOKENS = 8;

/** Where the signed manifest lives and the key it must verify against. */
export interface ManifestSource {
  manifestUrl: string;
  publicKey: string;
}

export interface EngineUpdateOptions {
  /** False: nothing downloads or installs. A pack already in use stays, and one on trial is still tested. */
  enabled: boolean;
  /**
   * Runs `test` on a small .gguf chat model on this phone, once there is memory for it, and gives back its answer.
   * Undefined when there is no model or no room: the pack is then tested on a later launch.
   */
  withTestModel: <T>(test: (path: string) => Promise<T>) => Promise<T | undefined>;
  /** What happened, for your log. */
  onEvent?: (line: string) => void;
  now?: number;
  source?: ManifestSource;
}

/** What the native store says this launch loaded. */
interface Status {
  /** False: this install takes new engines only with the app (EnginePacks.apply was told so, as on Google Play). */
  allowed?: boolean;
  bootPackId: string | null;
  trial: boolean;
  llamaBuild: number | null;
  /** The @ogai/llama.rn version of the pack this launch chose, or null. */
  engineVersion: string | null;
  /** The @ogai/llama.rn version this app bundles. */
  bundledVersion: string;
  /** Set once llama.rn loaded its libraries. */
  source: 'pack' | 'bundled' | null;
  error: string | null;
  reactNative: string;
  /** The llama.rn Java/JS bridge hash this app carries ('' when the package does not say). */
  bridge: string;
  /** This app's own version, like 0.0.137. */
  appVersion: string;
  abis: string[];
  /** The store's state.json. */
  state: string;
}
interface State {
  trial?: { id: string };
  rejected?: Record<string, string>;
  lastCheck?: number;
}

interface NativePacks {
  getStatus(): Promise<Status>;
  install(zip: string, entryJson: string): Promise<string>;
  accept(id: string): Promise<void>;
  keepOnTrial(id: string): Promise<void>;
  reject(id: string, reason: string): Promise<void>;
  noteCheck(at: number): Promise<void>;
  relaunch(): void;
}

const native = (): NativePacks | undefined =>
  Platform.OS === 'android' ? (NativeModules.OgaiEnginePack as NativePacks | undefined) : undefined;
const stateOf = (status: Status): State => JSON.parse(status.state) as State;
const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Why the pack is no good, or undefined when it answers. */
async function testPrompt(path: string): Promise<string | undefined> {
  let context: LlamaContext | undefined;
  try {
    const params = { model: path, n_ctx: TEST_CONTEXT, use_mlock: false, ...llamaLoadFor('android', 'cpu') };
    context = await initLlama(params);
    const { text } = await context.completion({ prompt: TEST_PROMPT, n_predict: TEST_TOKENS, temperature: 0 });
    return text.trim() ? undefined : `the test prompt on ${path.split('/').pop()} returned nothing`;
  } catch (error) {
    return `the test prompt on ${path.split('/').pop()} failed: ${say(error)}`;
  } finally {
    await context?.release();
  }
}

/** Settle a pack on trial: rejected when it did not load or fails the test prompt, else accepted. */
async function settleTrial(store: NativePacks, status: Status, options: EngineUpdateOptions): Promise<void> {
  const id = status.trial ? status.bootPackId : null;
  if (!id) return;
  if (status.source !== 'pack') {
    // llama.rn already fell back to the bundled engine in this process.
    const reason = `did not load: ${status.error ?? 'unknown'}`;
    options.onEvent?.(`${id} ${reason}`);
    await store.reject(id, reason);
    return;
  }
  const outcome = await options.withTestModel(async path => ({ problem: await testPrompt(path) }));
  if (!outcome) {
    options.onEvent?.(`${id} stays on trial: nothing to test it with yet`);
    await store.keepOnTrial(id);
  } else if (outcome.problem) {
    options.onEvent?.(`${id} rejected: ${outcome.problem}`);
    await store.reject(id, outcome.problem);
    store.relaunch(); // The pack's libraries leave only with the process.
  } else {
    options.onEvent?.(`${id} passed its test prompt`);
    await store.accept(id);
  }
}

/** Download, check and stage the newest pack; true when one is now on trial for the next launch. */
async function lookForNewer(store: NativePacks, status: Status, options: EngineUpdateOptions): Promise<boolean> {
  const { manifestUrl, publicKey } = options.source ?? ENGINE_PACK_SOURCE;
  const state = stateOf(status);
  if (!publicKey || state.trial) return false; // One trial at a time.
  const [body, signature] = await Promise.all(
    [manifestUrl, `${manifestUrl}.sig`].map(async url => {
      const answer = await fetch(url);
      if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
      return answer.text();
    })
  );
  const pack = choosePack(verifyManifest(body, signature, publicKey), {
    reactNative: status.reactNative,
    bridge: status.bridge,
    appVersion: status.appVersion,
    abis: status.abis,
    currentVersion: status.source === 'pack' && status.engineVersion ? status.engineVersion : status.bundledVersion,
    rejected: new Set(Object.keys(state.rejected ?? {}))
  });
  if (!pack) return false;
  await install(store, pack);
  options.onEvent?.(`${packId(pack)} (llama.cpp ${pack.llamaBuild}) is ready; it loads on the next launch`);
  return true;
}

async function install(store: NativePacks, pack: EnginePack): Promise<void> {
  const fs = files();
  const zip = `${fs.CachesDirectoryPath}/engine-pack-${packId(pack)}.zip`;
  try {
    const { statusCode } = await fs.downloadFile({ fromUrl: pack.url, toFile: zip }).promise;
    if (statusCode !== 200) throw new Error(`The pack download answered ${statusCode}`);
    if ((await fs.hash(zip, 'sha256')).toLowerCase() !== pack.sha256)
      throw new Error('The pack does not match its sha256');
    await store.install(zip, JSON.stringify(pack));
  } finally {
    if (await fs.exists(zip)) await fs.unlink(zip);
  }
}

export interface EngineUpdateInfo {
  /** Android takes signed packs over the air, unless its store forbids it. Else the engine updates with the app. */
  path: 'over-the-air' | 'with-app';
  /** The llama.cpp build this process runs. */
  llamaBuild: number | undefined;
  /** The @ogai/llama.rn version running, where the platform reports it. */
  version: string | null;
  source: 'pack' | 'bundled';
  /** When it last looked for a newer pack (ms), or null if it never has. */
  lastCheck: number | null;
}

/** Which engine runs and when a newer one was last looked for. Never throws: an unreadable store reads as bundled. */
export async function engineUpdateInfo(): Promise<EngineUpdateInfo> {
  const store = native();
  const unknown = { llamaBuild: llamaBuild(), version: null, source: 'bundled', lastCheck: null } as const;
  if (!store) return { path: 'with-app', ...unknown };
  try {
    const status = await store.getStatus();
    const pack = status.source === 'pack';
    return {
      path: status.allowed === false ? 'with-app' : 'over-the-air',
      llamaBuild: llamaBuild(),
      version: pack && status.engineVersion ? status.engineVersion : status.bundledVersion,
      source: pack ? 'pack' : 'bundled',
      lastCheck: stateOf(status).lastCheck ?? null
    };
  } catch {
    return { path: 'over-the-air', ...unknown };
  }
}

/** What a check the person asked for found: a pack ready for the next launch, nothing newer, or a failure. */
export type EngineCheckOutcome = 'staged' | 'current' | 'failed' | 'off' | 'unsupported';

/** The daily check, at once. Never throws. */
export async function checkEngineUpdate(options: EngineUpdateOptions): Promise<EngineCheckOutcome> {
  const store = native();
  if (!store) return 'unsupported';
  try {
    let status = await store.getStatus();
    if (status.allowed === false) return 'unsupported';
    if (!options.enabled) return 'off';
    await store.noteCheck(options.now ?? Date.now());
    // The pack on trial is the one this process runs, untested at launch (no model yet): test it now.
    if (status.trial && status.source === 'pack') {
      await settleTrial(store, status, options);
      status = await store.getStatus();
    }
    const { trial } = stateOf(status);
    if (trial) return trial.id === status.bootPackId ? 'current' : 'staged'; // a waiting pack loads on the next launch
    return (await lookForNewer(store, status, options)) ? 'staged' : 'current';
  } catch (error) {
    options.onEvent?.(`check failed: ${say(error)}`);
    return 'failed';
  }
}

/**
 * Call once after your app starts: it settles a pack on trial, then looks for a newer one, at most once a day. Never
 * throws; whatever fails here, the engine that loaded keeps running.
 */
export async function startEngineUpdates(options: EngineUpdateOptions): Promise<void> {
  const store = native();
  if (!store) return;
  const now = options.now ?? Date.now();
  try {
    await installJsi(); // llama.rn loads its libraries here, so the status says which ones.
    const status = await store.getStatus();
    if (status.allowed === false) return;
    setPackBuild(status.source === 'pack' ? status.llamaBuild : null);
    // A pack already on trial is in this process: it is still tested, so a broken one never stays.
    await settleTrial(store, status, options);
    if (!options.enabled || now - (stateOf(status).lastCheck ?? 0) < CHECK_EVERY_MS) return;
    await store.noteCheck(now);
    await lookForNewer(store, await store.getStatus(), options);
  } catch (error) {
    options.onEvent?.(`check failed: ${say(error)}`);
  }
}
