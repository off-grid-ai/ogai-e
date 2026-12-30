// How each engine is asked for the words in a part of a recording, and how its answer reads.
import type { LemonadeBody } from '../lemonade-run.js';
import { wavOf, type Part } from './recording.js';
import { whisperPrompt } from './whisper.js';

export interface SpeechModel {
  id: string;
  recipe?: string;
  downloaded?: boolean;
  checkpoint?: string;
  checkpoints?: Record<string, string>;
}

/** What a caller may ask for, beside the recording itself. */
export interface Wanted {
  language?: string;
  prompt?: string;
  temperature?: string;
  format: string;
  timestamps: boolean;
  skipSilence: boolean;
}

interface Listener {
  /** The longest part it takes at once. */
  partSeconds: number;
  ask(model: string, wanted: Wanted, part: Part): Promise<LemonadeBody>;
  /** Its answer as the others give theirs: `text`, and `segments` or the `heard_language` when it says them. */
  read(answer: Record<string, unknown>): Record<string, unknown>;
}

/** An engine takes no more than 100 MB at once, about 54 minutes. */
const LONG = 600;
/** These take a whole part into memory at once, and were trained and measured on parts of 30 seconds. */
export const SHORT = 30;

async function form(model: string, wanted: Wanted, part: Part, extra: Record<string, string>): Promise<LemonadeBody> {
  const fields = new FormData();
  fields.append('file', new Blob([wavOf(part.samples)], { type: 'audio/wav' }), 'audio.wav');
  fields.append('model', model);
  if (wanted.language) fields.append('language', wanted.language);
  if (wanted.temperature) fields.append('temperature', wanted.temperature);
  for (const [name, value] of Object.entries(extra)) if (value) fields.append(name, value);
  const packed = new Response(fields);
  return { body: new Uint8Array(await packed.arrayBuffer()), contentType: packed.headers.get('content-type')! };
}

const whisper: Listener = {
  partSeconds: LONG,
  ask: (model, wanted, part) =>
    form(model, wanted, part, {
      prompt: whisperPrompt(wanted.language, wanted.prompt),
      response_format: 'verbose_json'
    }),
  read: answer => answer
};

const other: Listener = {
  partSeconds: LONG,
  ask: (model, wanted, part) => form(model, wanted, part, { prompt: wanted.prompt ?? '', response_format: 'json' }),
  read: answer => answer
};

/** What Qwen3-ASR writes between the language it heard and the words. */
const WORDS_FOLLOW = '<asr_text>';

/** The languages Qwen3-ASR knows, by the names it writes (its model card). */
const QWEN_LANGUAGES: Readonly<Record<string, string>> = {
  en: 'English',
  zh: 'Chinese',
  yue: 'Cantonese',
  ar: 'Arabic',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  pt: 'Portuguese',
  id: 'Indonesian',
  it: 'Italian',
  ko: 'Korean',
  ru: 'Russian',
  th: 'Thai',
  vi: 'Vietnamese',
  ja: 'Japanese',
  tr: 'Turkish',
  hi: 'Hindi',
  ms: 'Malay',
  nl: 'Dutch',
  sv: 'Swedish',
  da: 'Danish',
  fi: 'Finnish',
  pl: 'Polish',
  cs: 'Czech',
  fil: 'Filipino',
  fa: 'Persian',
  el: 'Greek',
  hu: 'Hungarian',
  mk: 'Macedonian',
  ro: 'Romanian'
};

/** Qwen3-ASR is a chat model that hears: the sound is the whole question, and the answer is the words. */
const qwen: Listener = {
  partSeconds: SHORT,
  ask: (model, wanted, part) => {
    const data = Buffer.from(wavOf(part.samples)).toString('base64');
    const language = wanted.language && QWEN_LANGUAGES[wanted.language];
    const body = {
      model,
      messages: [
        { role: 'user', content: [{ type: 'input_audio', input_audio: { data, format: 'wav' } }] },
        // A known language starts the answer for it, as Qwen's own program does.
        ...(language ? [{ role: 'assistant', content: `language ${language}${WORDS_FOLLOW}` }] : [])
      ],
      temperature: Number(wanted.temperature ?? 0),
      // Its model card's limit. 30 seconds of speech is far fewer.
      max_tokens: 1024,
      stream: false
    };
    return Promise.resolve({
      body: JSON.stringify(body),
      contentType: 'application/json',
      route: '/api/v1/chat/completions'
    });
  },
  read: answer => {
    const said = (answer.choices as { message?: { content?: string } }[] | undefined)?.[0]?.message?.content ?? '';
    const at = said.indexOf(WORDS_FOLLOW);
    if (at < 0) return { text: said };
    const name = /language\s+([^<\s]+)/i.exec(said.slice(0, at))?.[1];
    const code = Object.keys(QWEN_LANGUAGES).find(key => QWEN_LANGUAGES[key] === name);
    return { text: said.slice(at + WORDS_FOLLOW.length), ...(code ? { heard_language: code } : {}) };
  }
};

/** How a speech model on llama.cpp is loaded: 30 s of sound is about 400 tokens, and no part is ever asked twice. */
export const QWEN_LOAD = { ctx_size: 4096, llamacpp_args: '--cache-ram 0' };

const LISTENERS: Readonly<Record<string, Listener>> = { whispercpp: whisper, llamacpp: qwen };

export const listenerFor = (recipe: string | undefined): Listener => LISTENERS[recipe ?? ''] ?? other;
