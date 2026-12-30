// eSpeak NG, which says how words sound. It is a program of its own in the engine folder, under its own licence (GPL),
// and is only ever run as one: nothing of it is in OGAI-E.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { joinPhonemeSegments, phonemeSegments } from './phonemes.js';

/** Where the engine folder keeps the program: a native one, or on Windows WebAssembly that Node.js runs. Windows Defender
 *  takes a small unsigned program like eSpeak's for a trojan and removes it, and every voice with it. */
export function espeakProgram(engineDir: string): string | undefined {
  const folder = path.join(engineDir, 'bin', 'espeak-ng');
  return ['espeak-ng.cjs', 'espeak-ng'].map(name => path.join(folder, name)).find(program => fs.existsSync(program));
}

/** How one run of words sounds, phonemes apart by `_`. The words go in on stdin: Windows garbles them in arguments. */
export function soundsOf(program: string, voice: string, words: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ['-q', '--ipa', '--sep=_', '-b', '1', '-v', voice, `--path=${path.dirname(program)}`, '--stdin'];
    const child = program.endsWith('.cjs')
      ? spawn(process.execPath, [program, ...args], {
          signal,
          windowsHide: true,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } // inside an Electron app, its own program is the Node.js
        })
      : spawn(program, args, { signal, windowsHide: true });
    const said: Buffer[] = [];
    const complained: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => said.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => complained.push(chunk));
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) return resolve(Buffer.concat(said).toString('utf8'));
      const why = Buffer.concat(complained).toString('utf8').trim() || 'it ended early';
      reject(new Error(`eSpeak could not read this in "${voice}": ${why}`));
    });
    // It may leave before it has read everything; `close` says why.
    child.stdin.on('error', () => undefined);
    // eSpeak drops the last letter of a text that doesn't end its line.
    child.stdin.end(`${words}\n`);
  });
}

/** The text as phonemes, with the punctuation eSpeak drops kept where it was. */
export async function phonemesOf(
  program: string,
  voice: string,
  text: string,
  toPhonemes: (ipa: string) => string,
  signal: AbortSignal
): Promise<string> {
  const segments = phonemeSegments(text).map(async ({ lead, words, punctuation }) => ({
    lead,
    phonemes: toPhonemes(words ? await soundsOf(program, voice, words, signal) : ''),
    punctuation
  }));
  return joinPhonemeSegments(await Promise.all(segments));
}
