// eSpeak NG, which says how words sound. It is a program of its own in the engine folder, under its own licence (GPL),
// and is only ever run as one: nothing of it is in OGAI-E.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { joinPhonemeSegments, phonemeSegments } from './phonemes.js';

/** Where the engine folder keeps the program: a native one, or on Windows WebAssembly that Node.js runs. Windows Defender
 *  takes a small unsigned program like eSpeak's for a trojan and removes it, and every voice with it. */
export function espeakProgram(engineDir: string): string | undefined {
  const folder = path.join(engineDir, 'bin', 'espeak-ng');
  return ['espeak-ng.cjs', 'espeak-ng'].map(name => path.join(folder, name)).find(program => fs.existsSync(program));
}

/** How one run of words sounds, phonemes apart by `_`. */
export async function soundsOf(program: string, voice: string, words: string, signal: AbortSignal): Promise<string> {
  const args = ['-q', '--ipa', '--sep=_', '-b', '1', '-v', voice, `--path=${path.dirname(program)}`, '--stdin'];
  // eSpeak drops the last letter of a text that doesn't end its line.
  const run = program.endsWith('.cjs') ? askOpen : runOnce;
  const { status, said, complained } = await run(program, args, `${words}\n`, signal);
  if (status === 0) return said;
  throw new Error(`eSpeak could not read this in "${voice}": ${complained.trim() || 'it ended early'}`);
}

interface Answer {
  status: number | null;
  said: string;
  complained: string;
}

/** The native program, once for each run of words. They go in on stdin: Windows garbles them in arguments. */
function runOnce(program: string, args: string[], words: string, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { signal, windowsHide: true });
    const said: Buffer[] = [];
    const complained: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => said.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => complained.push(chunk));
    child.once('error', reject);
    child.once('close', status =>
      resolve({
        status,
        said: Buffer.concat(said).toString('utf8'),
        complained: Buffer.concat(complained).toString('utf8')
      })
    );
    // It may leave before it has read everything; `close` says why.
    child.stdin.on('error', () => undefined);
    child.stdin.end(words);
  });
}

interface Open {
  child: ChildProcessWithoutNullStreams;
  waiting: Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>;
  quiet?: NodeJS.Timeout;
}
/** The script takes longer to start than to answer, so one process stays open for each engine folder. */
const open = new Map<string, Open>();
const QUIET_MS = 5 * 60_000;
let asked = 0;

function openProgram(program: string): Open {
  const already = open.get(program);
  if (already) return already;
  const child = spawn(process.execPath, [program], {
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } // inside an Electron app, its own program is the Node.js
  });
  const one: Open = { child, waiting: new Map() };
  open.set(program, one);
  const answers = child.stdout as Socket;
  let complained = '';
  const gone = (why: string): void => {
    if (open.get(program) === one) open.delete(program);
    clearTimeout(one.quiet);
    for (const { reject } of one.waiting.values()) reject(new Error(`eSpeak stopped: ${why}`));
    one.waiting.clear();
  };
  child.once('error', error => gone(error.message));
  child.once('close', () => gone(complained.trim() || 'it ended early'));
  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (chunk: Buffer) => (complained = (complained + chunk.toString('utf8')).slice(-2000)));
  createInterface({ input: child.stdout }).on('line', line => {
    const { id, ...answer } = JSON.parse(line) as Answer & { id: number };
    one.waiting.get(id)?.resolve(answer);
    one.waiting.delete(id);
    if (!one.waiting.size) answers.unref();
  });
  // It ends with OGAI-E, and keeps it running only while an answer is due.
  child.unref();
  for (const pipe of [child.stdin, answers, child.stderr]) (pipe as Socket).unref();
  return one;
}

function askOpen(program: string, args: string[], words: string, signal: AbortSignal): Promise<Answer> {
  signal.throwIfAborted();
  const one = openProgram(program);
  clearTimeout(one.quiet);
  one.quiet = setTimeout(() => {
    open.delete(program);
    one.child.stdin.end();
  }, QUIET_MS).unref();
  const id = ++asked;
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      one.waiting.delete(id);
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', stop, { once: true });
    const done = (): void => signal.removeEventListener('abort', stop);
    one.waiting.set(id, {
      resolve: answer => (done(), resolve(answer)),
      reject: error => (done(), reject(error))
    });
    (one.child.stdout as Socket).ref();
    one.child.stdin.write(`${JSON.stringify({ id, args, words })}\n`);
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
