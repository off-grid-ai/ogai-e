// The slice of React Native this package uses, so the workspace typechecks without installing React Native.
// Apps compile against their own react-native types; this file is not shipped.
declare module 'react-native' {
  export const NativeModules: Record<string, unknown>;
  export class NativeEventEmitter {
    constructor(module: unknown);
    addListener<T = unknown>(event: string, listener: (body: T) => void): { remove(): void };
  }
  export const AppState: {
    readonly currentState: string;
    addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
  };
  export const Platform: { OS: 'ios' | 'android' | 'web' | 'windows' | 'macos'; Version?: string | number };
}
