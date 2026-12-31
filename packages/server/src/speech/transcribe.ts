// Speech to text, the same for every caller: any sound file in, silence never reaches an engine, and Whisper is always
// asked for timed text, because plain text makes it drop the words that cross each 30 s window.
import path from 'node:path';
import { readAudioInput, type EngineRequest } from '@ogai/router';
import type { LemonadeBody, LemonadeRead } from '../lemonade-run.js';
import { listenerFor, type SpeechModel, type Wanted } from './listeners.js';
import { partFrom, samplesOf, type Part, type Recording } from './recording.js';
import { Upload } from './upload.js';
import { englishOnly, oneLine, readSegments, subtitles, whisperSize, wrongScript, type Segment } from './whisper.js';

/** The type of a refusal that a bigger model can put right. */
export const WRONG_SCRIPT = 'wrong_script';

/** Written here from the times, so a long recording's run on from part to part. */
const SUBTITLES = new Set(['srt', 'vtt']);

/** A form sends every field as text. */
const isTrue = (value: unknown): boolean => value === true || value === 'true';
const isFalse = (value: unknown): boolean => value === false || value === 'false';

function wantedFrom(input: Record<string, unknown>): Wanted {
  const { temperature, language } = input;
  return {
    language: typeof language === 'string' && language !== 'auto' && language ? language : undefined,
    prompt: typeof input.prompt === 'string' ? input.prompt : undefined,
    temperature: typeof temperature === 'number' || typeof temperature === 'string' ? String(temperature) : undefined,
    format: typeof input.response_format === 'string' ? input.response_format : 'json',
    timestamps: isTrue(input.timestamps),
    skipSilence: !isFalse(input.skip_silence)
  };
}

/** The recording in a request: an upload on this disk, or base64. */
export function recordingIn(input: Record<string, unknown>): Recording {
  if (input.audio instanceof Upload) {
    const { path: file, filename } = input.audio;
    return { file, extension: path.extname(filename).slice(1) || 'wav' };
  }
  const read = readAudioInput(input);
  if (!read.ok) throw Object.assign(new Error(read.error), { status: 400 });
  return { file: Buffer.from(read.value.audio, 'base64'), extension: read.value.extension };
}

/** The request for the engine, given the copy of the model it goes to, or the finished answer when nobody speaks. */
export async function transcription(
  model: SpeechModel,
  request: EngineRequest,
  { ffmpeg = 'ffmpeg', dir, signal }: { ffmpeg?: string; dir: string; signal?: AbortSignal }
): Promise<{ body: (copy: string) => Promise<LemonadeBody> } | { silent: Record<string, unknown> }> {
  const listener = listenerFor(model.recipe);
  const { wanted, first, after } = await openRecording(request, { ffmpeg, dir, signal }, listener.partSeconds);
  if (!first) return { silent: silence(wanted) };

  // One part after another, on the same engine. The last one's reply makes the answer of all of them.
  const ask = async (copy: string, part: Part, before: Heard[]): Promise<LemonadeBody> => ({
    ...(await listener.ask(copy, wanted, part)),
    read: async answer => {
      const said = listener.read(answer);
      const heard = [...before, heardIn(part, said)];
      const next = await after(part);
      return next ? { next: await ask(copy, next, heard) } : readAnswer(wanted, said, heard);
    }
  });
  return { body: copy => ask(copy, first, []) };
}

/** A recording, ready to be heard part by part. */
export async function openRecording(
  request: EngineRequest,
  { ffmpeg, dir, signal }: { ffmpeg: string; dir: string; signal?: AbortSignal },
  partSeconds: number
): Promise<{ wanted: Wanted; first: Part | undefined; after: (part: Part) => Promise<Part | undefined> }> {
  const samples = await samplesOf(recordingIn(request.input), { ffmpeg, dir, signal });
  const wanted = wantedFrom(request.input);
  const from = (at: number): Promise<Part | undefined> =>
    partFrom(samples, at, { partSeconds, skipSilence: wanted.skipSilence });
  return { wanted, first: await from(0), after: part => from(part.next) };
}

/** The answer when nobody speaks. */
export const silence = (wanted: Wanted): Record<string, unknown> => answerFor(wanted, { text: '', segments: [] });

/** What was said in one part, timed from the start of the whole recording. */
export interface Heard {
  text: string;
  /** The language it heard, when the engine says. */
  language?: string;
  segments: TimedText[];
}

type TimedText = Segment & { id?: number; words?: Segment[] };

export function heardIn(part: Part, answer: Record<string, unknown>): Heard {
  const text = oneLine(typeof answer.text === 'string' ? answer.text : '');
  const later = <Timed extends { start: number; end: number }>(timed: Timed): Timed => ({
    ...timed,
    start: timed.start + part.start,
    end: timed.end + part.start
  });
  const language = typeof answer.heard_language === 'string' ? answer.heard_language : undefined;
  // An engine that gives no times said it all somewhere in this part.
  if (!Array.isArray(answer.segments))
    return { text, language, segments: text ? [{ start: part.start, end: part.end, text }] : [] };
  const segments = (answer.segments as TimedText[]).map(segment => ({
    ...later(segment),
    ...(Array.isArray(segment.words) ? { words: segment.words.map(later) } : {})
  }));
  return { text, language, segments };
}

export function readAnswer(wanted: Wanted, last: Record<string, unknown>, heard: Heard[]): LemonadeRead {
  const text = oneLine(heard.map(part => part.text).join(' '));
  if (wrongScript(wanted.language, text))
    return {
      refused: {
        status: 422,
        type: WRONG_SCRIPT,
        message: 'This model wrote the Hindi in another script. A bigger Whisper model that knows Hindi gets it right.'
      }
    };
  const timed = heard.flatMap(part => part.segments).map((segment, id) => ({ ...segment, id }));
  const duration = timed.at(-1)?.end;
  const whole = heard.length > 1 && duration !== undefined ? { ...last, duration } : last;
  const language = wanted.language ?? heard.find(part => part.language)?.language;
  return { answer: answerFor({ ...wanted, language }, { ...whole, text, segments: timed }) };
}

/** Everything the engine said for `verbose_json`; else the words, and their times when they were asked for. */
function answerFor(wanted: Wanted, answer: Record<string, unknown> & { text: string }): Record<string, unknown> {
  if (wanted.format === 'verbose_json') return answer;
  if (SUBTITLES.has(wanted.format)) return { raw: subtitles(wanted.format, readSegments(answer)) };
  return {
    text: answer.text,
    ...(wanted.language ? { language: wanted.language } : {}),
    ...(wanted.timestamps ? { segments: readSegments(answer) } : {})
  };
}

/** The biggest Whisper model already here that knows more than English and is bigger than this one. */
export function biggerWhisper<Model extends SpeechModel>(
  than: SpeechModel,
  models: readonly Model[]
): Model | undefined {
  const nameOf = (model: SpeechModel): string => `${model.checkpoint ?? ''} ${model.id}`;
  return models
    .filter(model => model.recipe === 'whispercpp' && model.downloaded !== false && !englishOnly(nameOf(model)))
    .filter(model => whisperSize(nameOf(model)) > whisperSize(nameOf(than)))
    .sort((a, b) => whisperSize(nameOf(b)) - whisperSize(nameOf(a)))[0];
}
