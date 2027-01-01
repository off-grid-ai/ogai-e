// ogai-e: one command starts OGAI-E (POST /v1/run and the OpenAI routes) on Mac, Windows and Linux.
export { serve, defaultHome, shippedManifest, type ServeOptions, type RunningServer } from './server.js';
export {
  Gateway,
  listen,
  isEngineCall,
  lemonadeBody,
  modelServes,
  plainInput,
  ALIASES,
  SUGGESTED,
  SMALL_PULLS,
  chatSlotsFor,
  type GatewayOptions,
  type KnownModel
} from './gateway.js';
export { modelContext } from './model-context.js';
export { renamedReply } from './named-reply.js';
export { receiveForm, type Form } from './speech/upload.js';
export { INTEL_NPU, IntelNpu, type NpuLoad, type NpuOptions } from './npu.js';
export { planChats, type ChatRoom } from './chat-slots.js';
export { cardFor, cardsIn, type CardWork, type ListedDevice } from './devices.js';
export { ChipChoice, Drivers, type ChipPlan, type EnginesHere } from './chip-choice.js';
/** What an app needs to say a failed load in its own words. */
export {
  LOAD_FAILURE_CODES,
  requestFailure,
  type LoadFailureCode,
  type LoadFailureFacts,
  type RequestFailureCode
} from '@ogai/router';
/** What to tell a person when nothing here can take their request. */
export { cannotRun } from '@ogai/router';
/** What a chat model takes in memory, for an app that decides what stays loaded beside it. */
export { usualChatMB, usualContextMB } from '@ogai/router';
export {
  planFastestSettings,
  worthKeepingLoaded,
  type EngineType,
  type FastestSettings,
  type GpuPlacement,
  type SpeedKvCache,
  type SpeedSpeculativeMode
} from '@ogai/router';
export {
  LemonadeProcess,
  readEngineFolder,
  lemonadeConfig,
  bundledModels,
  chipsFor,
  engineBin,
  engineCards,
  engineEnv,
  extraEngines,
  startsOnThisSystem,
  usableChip,
  type EngineFolder,
  type EnginePrograms,
  type LemonadeOptions
} from './lemonade.js';
export {
  ask,
  localHost,
  patientFetch,
  lemonadeInfo,
  loadedBackend,
  ranHeaders,
  runOnLemonade,
  sendLemonadeVideo,
  LEMONADE_ROUTES,
  RECIPE_ENGINE,
  type LemonadeHost,
  type LemonadeBody,
  type LemonadeRun,
  type NotDone
} from './lemonade-run.js';
export {
  ensurePack,
  ensureAddon,
  addonInstalled,
  downloadVerified,
  unpackZst,
  readManifest,
  checkManifest,
  packKey,
  type PackAsset,
  type PackAddon,
  type PackManifest,
  type InstalledPack
} from './packs.js';
export {
  coreQuota,
  meminfoAvailableMB,
  vmStatAvailableMB,
  probeMachine,
  packChip,
  nvidiaDriver,
  hasNvidiaDriver,
  linuxDriverVersion,
  nvidiaMemoryNow,
  cardsSaid,
  nvidiaSmi,
  type Machine,
  type PackChip
} from './machine.js';
export {
  ggufShape,
  isMlxModel,
  MlxChoices,
  mlxLmLacks,
  mlxShape,
  mlxWins,
  sameModel,
  twinOf,
  type EngineMeasure,
  type InstalledForms,
  type MlxChoice,
  type ModelShape
} from './mlx-choice.js';
export { ensureMlxEnv, mlxPins, mlxReady, mlxRunsHere, mlxStore, type MlxPins } from './mlx.js';
export {
  VllmProcess,
  installVllm,
  VllmInstall,
  probeVllm,
  serveArgs,
  VLLM_INSTALL_BYTES,
  VLLM_ROUTES,
  type VllmOptions
} from './vllm.js';
export { freeBytes, checkpointBytes, noRoom } from './disk-room.js';
export { missingWindowsLibrary, startsOnce } from './starts.js';
export * from './store/index.js';
export {
  draftCompatibility,
  draftHeadType,
  ggufArchitecture,
  ggufChatTemplate,
  ggufContextLength,
  ggufDraftIdentity,
  ggufHasMtpHead,
  ggufUnknownType,
  isGgufFile,
  type DraftIdentity
} from './gguf-file.js';
export { runOnVllm, vllmTwin, vllmBody, repoFormat, VLLM_TWINS, type VllmTwin } from './vllm-run.js';
export { loadOptions } from './load-settings.js';
export { fillIn, type LoadFacts } from './load-rules.js';
export type { LoadedModel, LoadProgress, LoadSettings } from '@ogai/router';
// For a server the person added, which may hand back a tool call its model wrote as text.
export {
  clientThinking,
  detectThinkingDialect,
  offeredTools,
  cutOffCalls,
  wasCutOff,
  readToolRequests,
  requestedThinking,
  resolveToolName,
  sentCalls,
  StrayMarks,
  THINKING_MARKS,
  ThinkingReader,
  thinkingRequest,
  ToolRequestReader,
  withoutThinking,
  withWrittenCalls,
  WrittenCallFrames,
  type Offered,
  type ReplyPart,
  type ThinkingDialect,
  type ThinkingRequest
} from '@ogai/router';
/** Whether an engine folder can hear with Parakeet models, for an app that offers them. */
export { kevPythonIn, kevRunsHere, kevToFetch, type KevSource } from './kev/runtime.js';
/** The chips the small ONNX models can run on with an engine folder, for an app that offers a choice. */
export { automaticOnnx, onnxChipsHere, onnxConfig } from './onnx.js';
export { parakeetProgram } from './speech/parakeet.js';
