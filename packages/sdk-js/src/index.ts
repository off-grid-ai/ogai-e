// @ogai/sdk: local AI in three lines. A thin, typed client for the OGAI-E API (docs/API.md): chat, vision,
// embeddings, rerank, image, video, speech-to-text and text-to-speech, each reply saying where it ran.
// Zero runtime dependencies; uses the runtime's fetch, so it works in Node 18+, Deno, Bun, Electron and browsers.
export { Ogai, DEFAULT_BASE_URL, APP_BASE_URL } from './client';
export type {
  OgaiOptions,
  CallOptions,
  HelperOptions,
  LoadOptions,
  PassOptions,
  PullOptions,
  PullSource,
  RunOptions,
  SpeakOptions
} from './client';
export type {
  KvType,
  LoadedModel,
  TogetherPlan,
  LoadProgress,
  LoadSettings,
  MediaProgress,
  PullProgress,
  Speculative,
  StoppedModel
} from '@ogai/router';
export { ChatStream } from './stream';
export { fasterAnswers } from '@ogai/router';
export type {
  FasterAnswers,
  FasterDevice,
  FasterFile,
  LabelInput,
  LabelItem,
  OcrBlock,
  OcrInput,
  OcrPage
} from '@ogai/router';
export {
  OgaiError,
  ConnectionError,
  AuthenticationError,
  ModelNotInstalledError,
  EnginePinNotMetError,
  ModelLoadError,
  ProRequiredError,
  NoEngineError,
  BadRequestError,
  errorFrom
} from './errors';
export type { ErrorBody } from './errors';
export type * from './types';
