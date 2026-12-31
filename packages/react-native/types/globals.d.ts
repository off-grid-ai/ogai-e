// What React Native itself puts in scope, as far as this package uses it.
declare function setTimeout(run: () => void, ms: number): number;
declare function atob(base64: string): string;
declare function clearTimeout(timer: number | undefined): void;
interface AbortSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}
declare function fetch(url: string): Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
declare class URL {
  constructor(url: string);
  readonly protocol: string;
  readonly hostname: string;
}
