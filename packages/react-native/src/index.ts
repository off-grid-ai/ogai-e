// @ogai/react-native: OGAI-E on the phone. One call, run({ type, model, input }), runs chat, vision, embeddings and
// reranking on the phone's fastest chip with no server, offline once the model is on the phone, and every reply says
// where it ran.
export { run, load, unload, loadedModel, plan, tokenize, countTokens, forgetChat, saveChat, modelInfo } from './run';
export type { Placement, RunRequest, LoadedModel } from './run';
export type { RunOptions, RunResult, ResultByType, Timings } from './kinds';
export type { ChatResult, EmbedResult, RerankResult } from './textKinds';
export type { LabelResult } from './label';
export type { SttResult, TtsResult } from './speech/jobs';
export { kokoro } from './speech/kokoro';
export { phoneSpeech } from './speech/phoneSpeech';
export { isWhisperFile } from './speech/whisper';
export { cleanTranscript } from './speech/words';
export type { LivePiece, LiveSound, Segment, SpokenAudio, SttInput, TtsInput, Voice } from './speech/types';
export { pictureModelIn } from './media/pictureFiles';
export { missingPictureFiles, PICTURE_NETWORK, type PictureFolderKind } from './media/pictureParts';
export { clipChip, qualcommPictureBuild, type QualcommPictureBuild } from './media/chips';
export { clipsInTime, turboClipMinutes } from './media/clipTimes';
export { gpuHasRoomToDraw, pictureMemory } from './media/pictureMemory';
export type { PictureMemory, PictureModelSize } from './media/pictureMemory';
export { freePictureMemory, pictureGpuReady, preparePictureGpuAgain } from './media/localDream';
export type { ImageResult, Picture, MediaListeners } from './media/pictures';
export { clipStatus, clipStarts } from './media/clips';
export type { VideoResult, ClipListeners } from './media/clips';
export { measure, canMeasureApart } from './trial';
export type { MeasureRequest, Measurement, WordScore } from './trial';
export { forgetModelFiles, hasLiteRt, supportedMlxTypes } from './litert';
export { LITERT_LM_VERSION, liteRtNpuDriverSentence, liteRtNpuSocOf, liteRtRefusal, type LiteRtNpu } from './litertNpu';
export { startEngineUpdates, checkEngineUpdate, engineUpdateInfo } from './updates';
export type { EngineUpdateOptions, EngineUpdateInfo, EngineCheckOutcome } from './updates';
export { llamaBuild } from './updates/build';
export { OgaiError } from './errors';
export type { ChatInput, ChatMessage, ChatParams, FinishReason, ToolCall } from './chat';
export { toolTurnsAsWords } from './toolTurns';
export type { LoadSettings } from './settings';
export { copiesWeights } from './ggufFile';
export { inferenceThreads } from './tuning';
export { chatMemoryMB, chatRefusal, type ChatModelSize, type ChatToLoad } from './memory';
export { fitsBesideOthers, makeRoom, memoryReserveMB, modelLimitMB, modelShare, pictureRoom } from './room';
export type { LoadingMode, ModelHolder, ModelNeed, Room } from './room';
export { freesIdleSpeechForGeneration, memoryWarningVictims, type Resident } from '@ogai/router';
export { crashesOf, forgetCrashes, rememberCrash } from './crashes';
export type { CrashCause } from './crashes';
export { onEngineLog } from './log';
export { phone } from './phone';
export type { Phone } from './facts';
export { CATALOG, ensureModel, modelsDir } from './models';
export type { CatalogModel, ModelFile, ResolvedModel, DownloadProgress } from './models';
export { releaseAll } from './engine';
export {
  appleChip,
  deviceWord,
  engineFallbackSentence,
  gpuVerdict,
  hexagonArch,
  llamaDeviceRow,
  microBatchFor,
  phoneChipsSpeedUp,
  snapdragonNumber,
  socVendor,
  textNpuBlock,
  type GpuVerdict,
  type LlamaChip,
  type LlamaDeviceRow,
  type LlamaDeviceInfo,
  type PhoneIdentity,
  type SocVendor
} from './chips';
export type { LabelItem, EngineRanOn, EngineDevice, EngineRuntime, EngineType, MediaProgress } from '@ogai/router';
// For a server the person added, which may hand back a tool call its model wrote as text.
export {
  expectedAbilities,
  isOnlyToolCalls,
  offeredTools,
  cutOffCalls,
  wasCutOff,
  readToolRequests,
  sentCalls,
  templateThinks,
  THINKING_MARKS,
  ThinkingReader,
  ToolRequestReader,
  withoutThinking,
  type ReplyPart,
  type ReadReply,
  type WrittenCall
} from '@ogai/router';
// What a phone's own Gateway answers on each path, its page of examples included.
export { gatewayDocsPage, routeGatewayRequest } from '@ogai/router';
export { draftHeadFor, draftingFor, writesAhead } from './drafting';
export type { Drafting, DraftingAsked } from './drafting';
export * from './fastest';
export * from './agreement';
export {
  GGUF_MIN_BYTES,
  isGguf,
  LITERTLM_HEADER_BYTES,
  litertlmReadsPictures,
  loadFailure,
  MTP_DRAFT_TOKENS,
  saysTooLong,
  startsAsGguf,
  statedContextLimit,
  trainedContext
} from '@ogai/router';
export { sdCpuPictureMinutes, sdPicturesOnCpu } from './media/pictureTimes';
