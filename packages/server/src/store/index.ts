// The engines an app adds after its install: the NVIDIA pack and the engine store.
export { NvidiaPack, nvidiaPrograms, type NvidiaPackOptions } from './nvidia-pack.js';
export type { NvidiaPackAsset, NvidiaPackStatus } from './pack-asset.js';
export {
  downgradesShippedEngine,
  engineBuildOf,
  enginesToInstall,
  parseEngineIndex,
  type EngineRelease,
  type ShippedEnginePins
} from './engine-index.js';
export {
  activeEngineRoots,
  engineAnswered,
  engineFolderIn,
  enginesRoot,
  leaveFailedEngine,
  newerEngineFolder,
  readEngineRecord,
  writeEngineRecord,
  type InstalledEngines
} from './record.js';
export {
  createEngineUpdater,
  supplyVcRuntime,
  type EngineUpdater,
  type EngineUpdaterDeps,
  type EngineUpdateStatus
} from './updates.js';
export { proveEngine } from './prove.js';
export * from '../download-retry.js';
