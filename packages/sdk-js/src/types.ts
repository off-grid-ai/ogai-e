// The shapes on the wire. The request and `ran_on` come from @ogai/router, the same types the server routes
// with, so the client and the server can never disagree about a field.
import type {
  EngineDevice,
  EngineRanOn,
  EngineRequest,
  EngineRuntime,
  EngineSort,
  EngineType,
  LabelInput,
  LabelItem,
  OcrInput,
  OcrPage,
  ProviderPrefs
} from '@ogai/router';

export type { EngineDevice, EngineRuntime, EngineSort, EngineType, ProviderPrefs };

/**
 * Where a reply ran. `runtime` and `device` name the engine and chip that made it; `fallback_from` lists
 * every place tried first and why it moved. Empty means your first choice ran.
 */
export type RanOn = EngineRanOn & {
  /** The model that answered, when the server swapped in another one. */
  model?: string;
  /** Heavy steps each chip ran, for a model split across chips. */
  ops?: Record<string, number>;
};

export type FallbackStep = RanOn['fallback_from'][number];

// ─── What you send ──────────────────────────────────────────────────────────

export type Role = 'system' | 'user' | 'assistant' | 'developer';

export type ContentPart =
  | { type: 'text'; text: string }
  /** A picture for a vision model, as a data:image/png;base64 or data:image/jpeg;base64 address. */
  | { type: 'image_url'; image_url: { url: string } | string };

export interface Message {
  role: Role;
  content: string | ContentPart[];
}

export interface ChatInput {
  messages: Message[];
  [key: string]: unknown;
}

export interface EmbedTexts {
  input: string | string[];
  /**
   * A text too long for the model is cut, and still ends with its end token. `false` drops that token too, as
   * transformers.js does, so vectors you saved with it keep matching. ONNX models on a computer.
   */
  keep_end_token?: boolean;
  [key: string]: unknown;
}

export interface RerankInput {
  query: string;
  documents: (string | { text: string })[];
  top_n?: number;
  [key: string]: unknown;
}

export interface ImageInput {
  prompt: string;
  negative_prompt?: string;
  /** Written like "1024x1024". Leave out for the size set in the app. */
  size?: string;
  steps?: number;
  guidance?: number;
  seed?: number;
  /** Pictures to work from, as data: addresses. Most models start from one; some read several as references. */
  input_references?: (string | { image_url: { url: string } })[];
  /** How far the result may move away from the picture it starts from: 0 to 1. */
  strength?: number;
  /** Small add-on models that change the style or subject. Each `path` is a file on the server's disk. */
  loras?: { path: string; weight?: number }[];
  sampler?: string;
  scheduler?: string;
  /** Pictures to make, each from the next seed. */
  n?: number;
  /** Finish with the model's small decoder (its `tiny_decoder` file): faster, softer. */
  fast_decoder?: boolean;
  /** Keep the model in the computer's memory and move its parts to the graphics card as they are needed. Slower. It is
   *  done without asking when the card has no room for all of it. */
  save_memory?: boolean;
  /** Make it even when the model needs more memory than this computer has to spare. The computer may stop answering. */
  allow_low_memory?: boolean;
  [key: string]: unknown;
}

export interface VideoInput {
  prompt: string;
  negative_prompt?: string;
  size?: string;
  width?: number;
  height?: number;
  /** How long it is: in frames, or in seconds. */
  frames?: number;
  fps?: number;
  seconds?: number;
  steps?: number;
  guidance?: number;
  /** The same number with the same settings makes the same clip. */
  seed?: number;
  /** The picture it starts from, as base64 or a data: address. */
  image?: string;
  /** Up to four pictures of who or what is in it, for a model that reads them. */
  input_references?: string[];
  /** How closely it keeps to them. */
  reference_strength?: number;
  /** `false` finishes with the model's full decoder, not its small one: a little sharper, and minutes slower. */
  fast_decoder?: boolean;
  /** Keep the model in the computer's memory and move its parts to the graphics card as they are needed. Slower. It is
   *  done without asking when the card has no room for all of it. */
  save_memory?: boolean;
  [key: string]: unknown;
}

export interface SttInput {
  /**
   * The recording as base64, a data:audio/...;base64 address, or a `Blob`. A long one goes best as a `Blob`: from
   * `fs.openAsBlob(path)` it is sent off the disk and never held in memory.
   */
  audio: string | Blob;
  /** Its file name, so the format is known: "memo.wav", "call.mp3". */
  filename?: string;
  /** The language spoken, as a two-letter code. Left out, the model works it out. */
  language?: string;
  /** Names and unusual words that may come up, so they are spelled your way. */
  prompt?: string;
  /** Also give the time of each part, in `segments`. */
  timestamps?: boolean;
  /** A recording with no voice in it comes back empty at once. `false` sends it to the model all the same. */
  skip_silence?: boolean;
  response_format?: 'json' | 'text' | 'verbose_json';
  [key: string]: unknown;
}

export interface TtsInput {
  /** The words to speak. */
  input: string;
  voice?: string;
  response_format?: 'wav';
  [key: string]: unknown;
}

/**
 * Sound to get numbers for, on a model that listens, such as `openwakeword`: 96 numbers for each 80 ms, once 0.76 s was
 * heard. A small classifier can tell a word by them.
 */
export interface EmbedSound {
  /** Base64, or a `data:` address. Any sound file; a 16 kHz mono WAV needs no ffmpeg. */
  audio: string;
  /** A name for a sound that goes on, such as a microphone: each request carries on from the last under this name. */
  stream?: string;
  [key: string]: unknown;
}

export type EmbedInput = EmbedTexts | EmbedSound;

/** A recording to tell the people apart in, with the model `speakers`. */
export interface LabelSound {
  /** Any sound or video file, as base64 or a `Blob`. A long one goes best as a `Blob`, from `fs.openAsBlob(path)`. */
  audio: string | Blob;
  [key: string]: unknown;
}

export interface InputByType {
  chat: ChatInput;
  embed: EmbedInput;
  rerank: RerankInput;
  label: LabelInput | LabelSound;
  ocr: OcrInput;
  image: ImageInput;
  video: VideoInput;
  stt: SttInput;
  tts: TtsInput;
}

/** Routing choices you can add to any call: pin an engine or chip, or say what to try first. */
export type Routing = Pick<EngineRequest, 'engine' | 'device' | 'provider'>;

/** One request to `POST /v1/run`. The fields are @ogai/router's EngineRequest, with the input typed by `type`. */
export type RunRequest<T extends EngineType = EngineType> = Routing & {
  type: T;
  /** Leave out to use the model picked in the app for this type. */
  model?: string;
  input: InputByType[T];
  params?: Record<string, unknown>;
  stream?: boolean;
};

// ─── What you get back ──────────────────────────────────────────────────────

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  [key: string]: unknown;
}

export interface ChatReply {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: {
    index: number;
    message: { role: 'assistant'; content: string; reasoning_content?: string };
    finish_reason: 'stop' | 'length' | (string & {}) | null;
  }[];
  usage?: Usage;
  ran_on: RanOn;
  /** The answer's text, read from the first choice for you. */
  text: string;
  /** The model's thinking, for a reasoning model. With a low `max_tokens` it can use up the whole reply, leaving `text` empty. */
  reasoning?: string;
}

export interface ChatChunk {
  id?: string;
  object: 'chat.completion.chunk';
  created?: number;
  model?: string;
  choices: {
    index: number;
    /** Missing on some servers' closing frame. */
    delta?: { role?: 'assistant'; content?: string; reasoning_content?: string };
    finish_reason: string | null;
  }[];
  /** Present on the last frame: where the whole reply ran. */
  ran_on?: RanOn;
}

export interface EmbedReply {
  object: 'list';
  model: string;
  data: { object: 'embedding'; index: number; embedding: number[] }[];
  usage?: Usage;
  ran_on: RanOn;
  /** One vector per text you sent, in order. */
  vectors: number[][];
}

export interface RerankReply {
  object?: 'list';
  model?: string;
  results: { index: number; relevance_score: number; document?: unknown }[];
  ran_on: RanOn;
}

export interface LabelReply {
  model?: string;
  /** What the model said, the likeliest first: `items[0]` is its pick. Who speaks when comes in the order of time. */
  items: LabelItem[];
  /** How each person in a recording sounds, by their label. Two of the same person are alike (by cosine). */
  voices?: Record<string, number[]>;
  ran_on: RanOn;
}

export interface OcrReply {
  /** The model that read it, or the computer's own reader: `apple-vision`, `windows-ocr`. */
  model: string;
  /** All the words, pages apart by an empty line. */
  text: string;
  pages: OcrPage[];
  ran_on: RanOn;
}

export interface ImageReply {
  created: number;
  model?: string;
  size?: string;
  /** The steps and guidance it was made with, also when the model's own settings chose them. */
  steps?: number;
  guidance?: number;
  data: { b64_json?: string; url?: string; mime_type?: string; seed?: number; revised_prompt?: string }[];
  revised_prompt?: string;
  ran_on: RanOn;
  /** The first picture's bytes, decoded for you. Empty when the server sent a URL instead. */
  image: Uint8Array;
}

export interface VideoReply {
  id?: string;
  status?: string;
  model?: string;
  /** What it was made with. A size or length the model can't draw is the nearest one it can. */
  size?: string;
  frames?: number;
  fps?: number;
  seconds?: number;
  steps?: number;
  guidance?: number;
  seed?: number;
  /** Where the server keeps it for an hour. */
  url?: string;
  mime_type?: string;
  ran_on: RanOn;
  /** The clip's bytes, fetched for you. With the sound, when the model makes any. */
  video?: Uint8Array;
  [key: string]: unknown;
}

export interface SttReply {
  text: string;
  language?: string;
  /** Each part with its start and end in seconds, when you asked for `timestamps`. */
  segments?: { start: number; end: number; text: string }[];
  /** Nobody speaks in the recording, so no model was run. */
  silent?: boolean;
  ran_on: RanOn;
  [key: string]: unknown;
}

export interface TtsReply {
  /** The spoken words as a WAV file. */
  audio: Uint8Array;
  contentType: string;
  ran_on: RanOn;
}

export interface ReplyByType {
  chat: ChatReply;
  embed: EmbedReply;
  rerank: RerankReply;
  label: LabelReply;
  ocr: OcrReply;
  image: ImageReply;
  video: VideoReply;
  stt: SttReply;
  tts: TtsReply;
}

export interface ModelEntry {
  id: string;
  object: 'model';
  created?: number;
  owned_by?: string;
  type?: EngineType;
  kind?: string;
  loaded?: boolean;
  [key: string]: unknown;
}
