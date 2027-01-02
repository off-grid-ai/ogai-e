// @ogai/router: the OGAI-E router. One request shape for chat, vision, embed, rerank, image, video, STT and TTS;
// a plan of (runtime, device) steps ranked fastest first; and a reply that says where it ran and why it moved.
// Pure TypeScript: no IO, no clocks, no runtime dependencies. Hosts supply the device scan and the step executor.
export * from './engine';
export * from './backend-policy';
export * from './gateway-wire';
export * from './gateway-run';
export * from './gateway-docs';
export * from './gateway-concurrency';
export * from './scheduler';
export * from './gguf';
export * from './litertlm';
export * from './load-failure';
export * from './residency';
export * from './tool-names';
export * from './tool-requests';
export * from './abilities';
export * from './thinking';
export * from './pictures';
export * from './clips';
export { readPicture, type Read } from './reading';
export * from './label';
export * from './pages';
export type * from './loading';
export * from './together';
export * from './faster';
export * from './fastest-settings';
