// The slice of React Native this package uses, so the workspace typechecks without installing React Native.
// Apps compile against their own react-native types; this file is not shipped.
declare module 'react-native' {
  export const NativeModules: Record<string, unknown>;
  export class NativeEventEmitter {
    constructor(module: unknown);
    addListener(event: string, listener: (body: unknown) => void): { remove(): void };
  }
  export const Platform: { OS: 'ios' | 'android' | 'web' | 'windows' | 'macos' };
}
