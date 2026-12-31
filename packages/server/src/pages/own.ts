// The page readers a computer comes with. Apple's Vision reads pictures and PDFs, through a small program of ours in the
// engine folder. Windows has its own, reached through PowerShell, and is the only one here that gives each word a box.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OcrAsk, OcrBlock, OcrPage } from '@ogai/router';

const run = promisify(execFile);

export const APPLE_VISION = 'apple-vision';
export const WINDOWS_OCR = 'windows-ocr';

const MOST_OUTPUT = 64 * 1024 * 1024;
const PICTURE_WITHIN_MS = 60_000;
/** The first use on a computer starts PowerShell and loads the language. */
const WINDOWS_WITHIN_MS = 10_000;
/** Vision reads two pages in little more time than one. */
const PDF_SIDE_BY_SIDE = 2;

export interface OwnReader {
  id: string;
  /** What it runs on, when it says. Vision places its own work. */
  device: 'cpu' | 'unknown';
  readsPdf: boolean;
  /** `file` is the picture or the PDF, on this disk. */
  read(ask: OcrAsk, file: string, signal: AbortSignal): Promise<OcrPage[]>;
}

/** Apple's Vision, when the engine folder has the program for it. Only a Mac's does. */
export function appleReader(engineDir: string): OwnReader | undefined {
  const program = path.join(engineDir, 'bin', 'apple-ocr', 'apple-ocr');
  if (!fs.existsSync(program)) return undefined;
  return {
    id: APPLE_VISION,
    device: 'unknown',
    readsPdf: true,
    read: (ask, file, signal) =>
      ask.pdf ? readPdf(program, file, ask.pages, signal) : readPicture(program, ['--json', file], signal)
  };
}

export function windowsReader(platform: string = process.platform): OwnReader | undefined {
  if (platform !== 'win32') return undefined;
  const flags = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
  return {
    id: WINDOWS_OCR,
    device: 'cpu',
    readsPdf: false,
    read: (_, file, signal) => readPicture('powershell.exe', [...flags, windowsScript(file)], signal, WINDOWS_WITHIN_MS)
  };
}

/** The computer's own reader for this request, or undefined when a model is to read it. */
export function ownReaderFor(readers: readonly OwnReader[], asked: string, words: boolean): OwnReader | undefined {
  if (asked) return readers.find(({ id }) => id === asked);
  // Windows' reader is for words: a model reads whole pages better, and needs no language pack.
  return readers.find(({ id }) => id === APPLE_VISION || (id === WINDOWS_OCR && words));
}

interface Said {
  width?: number;
  height?: number;
  blocks?: OcrBlock[] | OcrBlock;
}

async function readPicture(
  program: string,
  args: string[],
  signal: AbortSignal,
  timeout = PICTURE_WITHIN_MS
): Promise<OcrPage[]> {
  const { stdout } = await run(program, args, { signal, timeout, maxBuffer: MOST_OUTPUT, windowsHide: true });
  const { width, height, blocks = [] } = JSON.parse(stdout) as Said;
  // PowerShell writes a list of one as the one thing in it.
  const all = [blocks].flat();
  return [{ page: 1, width, height, text: all.map(({ text }) => text).join('\n'), blocks: all }];
}

/** One line of JSON for each page, so many pages cost one start of the program. */
async function readPdf(program: string, file: string, pages: number[], signal: AbortSignal): Promise<OcrPage[]> {
  const lanes = Array.from({ length: Math.min(PDF_SIDE_BY_SIDE, pages.length) }, (_, lane) =>
    pages.filter((_page, index) => index % PDF_SIDE_BY_SIDE === lane)
  );
  const said = await Promise.all(
    lanes.map(lane =>
      run(program, ['--pdf', file, '--pages', lane.join(',')], { signal, maxBuffer: MOST_OUTPUT }).then(
        ({ stdout }) => stdout
      )
    )
  );
  const read = new Map(
    said
      .join('')
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line) as { page: number; text: string })
      .map(({ page, text }) => [page, text])
  );
  return pages.map(page => ({ page, text: read.get(page) ?? '', blocks: [] }));
}

const quoted = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/** Windows.Media.Ocr, a word at a time. */
function windowsScript(file: string): string {
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
function Await($operation, $resultType) {
  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
  } | Select-Object -First 1
  $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait()
  return $task.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync(${quoted(file)})) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { throw 'No Windows OCR language is installed.' }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$blocks = @()
foreach ($line in $result.Lines) {
  foreach ($word in $line.Words) {
    $r = $word.BoundingRect
    $blocks += [ordered]@{
      text = $word.Text
      confidence = 1.0
      bounds = [ordered]@{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height }
    }
  }
}
[ordered]@{ width=$bitmap.PixelWidth; height=$bitmap.PixelHeight; blocks=$blocks } | ConvertTo-Json -Depth 5 -Compress
`.trim();
}
