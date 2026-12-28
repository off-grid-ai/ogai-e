// @ogai/react-native: OGAI-E on the phone. One call, run({ type, model, input }), runs chat, vision and embeddings
// on the phone's fastest chip with no server, offline once the model is on the phone, and every reply says where it ran.
export { run, plan, OgaiError } from './run';
export type { RunRequest, RunOptions, RunResult, ChatResult, EmbedResult, Timings } from './run';
export { phone } from './phone';
export type { Phone } from './facts';
export { CATALOG, ensureModel, modelsDir } from './models';
export type { CatalogModel, ModelFile, ResolvedModel, DownloadProgress } from './models';
export { releaseAll } from './engine';
export { deviceWord, engineFallbackSentence } from './chips';
export type { EngineRanOn, EngineDevice, EngineRuntime, EngineType } from '@ogai/router';
