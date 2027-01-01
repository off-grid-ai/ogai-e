// One start of an engine program, before anything relies on it.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { engineEnv } from './lemonade.js';

/**
 * Starts an engine program once, with the libraries beside it, and resolves when it could say its version.
 * Rejects with Node's error, whose `code` is the exit status: on Windows 0xc0000135 means a missing DLL.
 */
export async function startsOnce(program: string, timeout = 30_000): Promise<void> {
  const dir = path.dirname(program);
  const env = engineEnv({ dir, backend: '', models: [], programs: { llama: { cpu: program } } });
  await promisify(execFile)(program, ['--version'], {
    env: { ...process.env, ...env, ...(process.platform === 'linux' ? {} : { DYLD_LIBRARY_PATH: dir }) },
    timeout,
    windowsHide: true
  });
}

/** Whether a program's exit status is Windows' for a missing DLL (STATUS_DLL_NOT_FOUND): unsigned on some versions of
 *  Node, signed on others. */
export const missingWindowsLibrary = (code: unknown): boolean =>
  code === 0xc0000135 || code === 0xc0000135 - 0x1_0000_0000;
