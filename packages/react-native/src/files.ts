declare const require: (id: string) => unknown;

/** The slice of @dr.pogodin/react-native-fs this package uses. */
export interface Fs {
  DocumentDirectoryPath: string;
  CachesDirectoryPath: string;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  moveFile(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  stat(path: string): Promise<{ size: number | string }>;
  hash(path: string, algorithm: 'sha256'): Promise<string>;
  readFile(path: string, encoding: 'base64' | 'utf8'): Promise<string>;
  writeFile(path: string, contents: string, encoding: 'base64' | 'utf8'): Promise<void>;
  readDir(path: string): Promise<{ name: string; path: string; size?: number; mtime?: Date; isFile(): boolean }[]>;
  downloadFile(options: {
    fromUrl: string;
    toFile: string;
    progressInterval?: number;
    progress?: (res: { bytesWritten: number; contentLength: number }) => void;
  }): { promise: Promise<{ statusCode: number; bytesWritten: number }> };
}

/** The phone's files, or undefined in an app that did not install the file package. */
export function filesIfInstalled(): Fs | undefined {
  try {
    return require('@dr.pogodin/react-native-fs') as Fs;
  } catch {
    return undefined;
  }
}

export function files(): Fs {
  const fs = filesIfInstalled();
  if (fs) return fs;
  throw new Error(
    'Downloading a model needs @dr.pogodin/react-native-fs. Install it, or pass a local file path as `model`.'
  );
}
