// Speech to text, the same for every caller: any sound file in, silence never reaches an engine, and Whisper is always
// asked for timed text, because plain text makes it drop the words that cross each 30 s window.
import path from 'node:path';
import { readAudioInput, type EngineRequest } from '@ogai/router';
import type { LemonadeBody, LemonadeRead } from '../lemonade-run.js';
import { partFrom, samplesOf, wavOf, type Part, type Recording } from './recording.js';
import { Upload } from './upload.js';
import {
  englishOnly,
  oneLine,
  readSegments,
  subtitles,
  whisperPrompt,
  whisperSize,
  wrongScript,
  type Segment
} from './whisper.js';

interface SpeechModel {
  id: string;
  recipe?: string;
  downloaded?: boolean;
  checkpoint?: string;
}

/** What a caller may ask for, beside the recording itself. */
interface Wanted {
  language?: string;
  prompt?: string;
  temperature?: string;
  format: string;
  timestamps: boolean;
  skipSilence: boolean;
}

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
function recordingIn(input: Record<string, unknown>): Recording {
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
  const samples = await samplesOf(recordingIn(request.input), { ffmpeg, dir, signal });
  const wanted = wantedFrom(request.input);
  const first = await partFrom(samples, 0, wanted.skipSilence);
  if (!first) return { silent: answerFor(wanted, { text: '', segments: [] }) };

  // One part after another, on the same engine. The last one's reply makes the answer of all of them.
  const ask = async (copy: string, part: Part, before: Heard[]): Promise<LemonadeBody> => ({
    ...(await formFor({ ...model, id: copy }, wanted, part)),
    read: async answer => {
      const heard = [...before, heardIn(part, answer)];
      const next = await partFrom(samples, part.next, wanted.skipSilence);
      return next ? { next: await ask(copy, next, heard) } : readAnswer(wanted, answer, heard);
    }
  });
  return { body: copy => ask(copy, first, []) };
}

async function formFor(model: SpeechModel, wanted: Wanted, part: Part): Promise<LemonadeBody> {
  const whisper = model.recipe === 'whispercpp';
  const form = new FormData();
  form.append('file', new Blob([wavOf(part.samples)], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', model.id);
  if (wanted.language) form.append('language', wanted.language);
  const prompt = whisper ? whisperPrompt(wanted.language, wanted.prompt) : wanted.prompt;
  if (prompt) form.append('prompt', prompt);
  if (wanted.temperature) form.append('temperature', wanted.temperature);
  form.append('response_format', whisper ? 'verbose_json' : 'json');
  const packed = new Response(form);
  return { body: new Uint8Array(await packed.arrayBuffer()), contentType: packed.headers.get('content-type')! };
}

/** What was said in one part, timed from the start of the whole recording. */
interface Heard {
  text: string;
  segments: TimedText[];
}

type TimedText = Segment & { id?: number; words?: Segment[] };

function heardIn(part: Part, answer: Record<string, unknown>): Heard {
  const text = oneLine(typeof answer.text === 'string' ? answer.text : '');
  const later = <Timed extends { start: number; end: number }>(timed: Timed): Timed => ({
    ...timed,
    start: timed.start + part.start,
    end: timed.end + part.start
  });
  // An engine that gives no times said it all somewhere in this part.
  if (!Array.isArray(answer.segments))
    return { text, segments: text ? [{ start: part.start, end: part.end, text }] : [] };
  const segments = (answer.segments as TimedText[]).map(segment => ({
    ...later(segment),
    ...(Array.isArray(segment.words) ? { words: segment.words.map(later) } : {})
  }));
  return { text, segments };
}

function readAnswer(wanted: Wanted, last: Record<string, unknown>, heard: Heard[]): LemonadeRead {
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
  return { answer: answerFor(wanted, { ...whole, text, segments: timed }) };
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
