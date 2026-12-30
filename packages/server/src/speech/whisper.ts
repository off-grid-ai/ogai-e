// How Whisper is asked for a transcript, and how its answer is read.

/**
 * One beam and one candidate: on 100 LibriSpeech test-clean clips with large-v3-turbo, whisper.cpp's own 5 beams took
 * twice as long (0.065 against 0.031 of real time on an M-series Mac) for no better words (1.66% wrong against 1.49%).
 * `-mc 0` feeds no earlier words back, which is how it falls into a loop; `-sns` leaves out "(music)" and the like.
 */
export const whisperFlags = (threads: number): string => `-bs 1 -bo 1 -mc 0 -sns -t ${threads}`;

/** All but two threads, which stay free for the rest of the computer. */
export const speechThreads = (threads: number): number => Math.max(1, threads - 2);

/** Whisper reads only the last 224 tokens of a prompt. */
const PROMPT_CHARS = 800;

/** "This audio is in Hindi. Write Hindi in the Devanagari script only." Without it small models write Latin or Urdu. */
const HINDI_PROMPT = 'यह ऑडियो हिंदी में है। हिंदी को केवल देवनागरी लिपि में लिखें।';

export function whisperPrompt(language: string | undefined, prompt: string | undefined): string {
  const words = [language === 'hi' ? HINDI_PROMPT : '', prompt?.trim() ?? ''].filter(Boolean).join(' ');
  return words.slice(0, PROMPT_CHARS);
}

/** Hindi that came back in another script: the model is too small for it, and a bigger one gets it right. */
export const wrongScript = (language: string | undefined, text: string): boolean =>
  language === 'hi' && text.trim() !== '' && !/\p{Script=Devanagari}/u.test(text);

/** A model's rank by the size in its name, from tiny to large. */
export function whisperSize(file: string): number {
  return ['tiny', 'base', 'small', 'medium', 'large'].findIndex(size => file.toLowerCase().includes(size));
}

/** Knows English only. */
export const englishOnly = (file: string): boolean => /\.en\b/i.test(file);

export interface Segment {
  start: number;
  end: number;
  text: string;
}

/** The timed parts of an answer, in seconds, without the empty ones. */
export function readSegments(answer: Record<string, unknown>): Segment[] {
  if (!Array.isArray(answer.segments)) return [];
  return (answer.segments as Partial<Segment>[])
    .map(({ start = 0, end = 0, text = '' }) => ({ start, end, text: oneLine(text) }))
    .filter(({ text }) => text !== '');
}

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Seconds as `00:01:02,345`, with a dot in WebVTT. */
function clock(seconds: number, point: string): string {
  const ms = Math.round(seconds * 1000);
  const two = (value: number): string => String(Math.floor(value)).padStart(2, '0');
  return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)}${point}${String(ms % 1000).padStart(3, '0')}`;
}

/** The timed parts as a subtitle file, `srt` or `vtt`. */
export function subtitles(format: string, segments: Segment[]): string {
  const point = format === 'srt' ? ',' : '.';
  const lines = segments.map(({ start, end, text }, i) => {
    const times = `${clock(start, point)} --> ${clock(end, point)}\n${text}\n`;
    return format === 'srt' ? `${i + 1}\n${times}` : times;
  });
  return `${format === 'vtt' ? 'WEBVTT\n\n' : ''}${lines.join('\n')}`;
}
