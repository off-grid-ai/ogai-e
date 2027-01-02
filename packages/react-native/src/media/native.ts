import { NativeEventEmitter, NativeModules } from 'react-native';
import type { EngineRanOn } from '@ogai/router';
import { OgaiError } from '../errors';

/** What React Native wants of a native module that sends events. */
export interface Emits {
  addListener(event: string): void;
  removeListeners(count: number): void;
}

/** The native engines behind pictures and clips. Each is there only in an app that was built with it. */

export interface NativeDrawn {
  imagePath: string;
  width: number;
  height: number;
  seed: number;
  /** The chip that drew it, when the engine tells. 'unknown' says it never does. */
  device?: EngineRanOn['device'];
}

/** stable-diffusion.cpp (android/…/media/SdCppModule.kt, ios/pictures/SdCppModule.mm). */
export interface NativeSdCpp extends Emits {
  loadImageModel(input: Record<string, unknown>): Promise<boolean>;
  unloadImageModel(): Promise<boolean>;
  generateImage(input: Record<string, unknown>): Promise<NativeDrawn>;
  generate(input: Record<string, unknown>): Promise<{ path: string }>;
  upscaleVideo(input: Record<string, unknown>): Promise<{ path: string }>;
  /** Android only: its engine goes on in a service of its own while the app's JavaScript starts again. On iPhone a clip
   *  ends with the app, so there is none to ask about. */
  getVideoStatus?(outputPath: string): Promise<NativeClipStatus | null>;
  cancel(): Promise<void>;
}

export interface NativeClipStatus {
  path: string;
  phase: 'running' | 'succeeded' | 'failed';
  stage: ClipStage;
  step: number;
  total: number;
  backend?: string | null;
  preview?: ClipPreview;
  code?: string;
  error?: string;
}
export type ClipStage = 'preparing' | 'conditioning' | 'generating' | 'decoding' | 'encoding';
export interface ClipPreview {
  path: string;
  width: number;
  height: number;
}

/** Core ML (ios/pictures/CoreMlModule.swift). */
export interface NativeCoreMl extends Emits {
  loadModel(input: Record<string, unknown>): Promise<boolean>;
  unloadModel(): Promise<boolean>;
  isModelLoaded(): Promise<boolean>;
  generateImage(input: Record<string, unknown>): Promise<NativeDrawn>;
  cancelGeneration(): Promise<boolean>;
}

/** Local Dream (local-dream/android/…/LocalDreamModule.kt). */
export interface NativeLocalDream extends Emits {
  /** Says what it started: 'qnn', or another engine when the NPU refused the model. */
  loadModel(input: { modelPath: string; backend: 'mnn' | 'qnn' }): Promise<string>;
  unloadModel(): Promise<boolean>;
  generateImage(input: Record<string, unknown>): Promise<NativeDrawn>;
  cancelGeneration(): Promise<boolean>;
  hasOpenCLCache(folder: string): Promise<boolean>;
  clearOpenCLCache(folder: string): Promise<number>;
}

interface Modules {
  OgaiLocalDream: NativeLocalDream;
  OgaiSdCpp: NativeSdCpp;
  OgaiCoreMl: NativeCoreMl;
}

export const nativeEngine = <Name extends keyof Modules>(name: Name): Modules[Name] | undefined =>
  (NativeModules as Partial<Modules>)[name];

/** The native engine, or why this app does not have it. */
export function needEngine<Name extends keyof Modules>(name: Name): Modules[Name] {
  const native = nativeEngine(name);
  if (native) return native;
  if (name === 'OgaiLocalDream' && nativeEngine('OgaiSdCpp'))
    throw new OgaiError(
      'This app was built without Local Dream, the engine that draws with MNN and Qualcomm NPU picture models. Use a stable-diffusion.cpp model (GGUF or safetensors), or add ext.ogaiLocalDream = true after reading its licence.',
      501,
      [],
      'engine_missing'
    );
  throw new OgaiError(
    'This app was built without the picture and video engines. Turn them on with ogaiMedia (Android) or $OgaiMedia (iPhone), then build it again.',
    501,
    [],
    'engine_missing'
  );
}

/** Hear an engine's events while `job` runs. */
export async function hearing<Event, T>(
  native: Emits,
  event: string,
  hear: (event: Event) => void,
  job: () => Promise<T>
): Promise<T> {
  const listener = new NativeEventEmitter(native).addListener(event, hear);
  try {
    return await job();
  } finally {
    listener.remove();
  }
}

/** The engine does one thing at a time and is doing something else. No other chip would help. */
export const isBusy = (error: unknown): boolean => /_BUSY$/.test(String((error as { code?: unknown } | null)?.code));
export const busy = (): OgaiError =>
  new OgaiError('A picture or a clip is already being made. Try again when it is done.', 409, [], 'busy');
export const stopped = (): OgaiError => new OgaiError('Stopped.', 499, [], 'stopped');
export const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));
