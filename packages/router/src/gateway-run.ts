/**
 * What a Gateway is asked to run, read once for every host. `POST /v1/run` carries an EngineRequest; the
 * OpenAI paths (`/v1/embeddings`, `/v1/images/generations`...) are the same request in OpenAI's words, so
 * both become one EngineRequest here and the app dispatches on its type. The engines belong to the app.
 */
import {
  ENGINE_TYPES,
  type EngineDevice,
  type EngineRequest,
  type EngineRuntime,
  type EngineType,
  type ProviderPrefs
} from './engine/contract';
import type { EngineRanOn } from './engine/hosts';
import { decodeUtf8, type GatewayHttpRequest, type GatewayRunRoute } from './gateway-wire';

type Fields = Record<string, unknown>;
type Read<T> = { ok: true; value: T } | { ok: false; error: string };

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const good = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

// ─── Form uploads and base64 ─────────────────────────────────────────────────

export interface GatewayFormPart {
  name: string;
  filename?: string;
  bytes: Uint8Array;
}

function indexOfBytes(bytes: Uint8Array, wanted: readonly number[], from: number): number {
  for (let i = from; i <= bytes.length - wanted.length; i++) {
    let k = 0;
    while (k < wanted.length && bytes[i + k] === wanted[k]) k++;
    if (k === wanted.length) return i;
  }
  return -1;
}

const codes = (value: string): number[] => Array.from(value, ch => ch.charCodeAt(0));

/** The parts of a multipart/form-data body, or null when it is not one. */
export function readGatewayForm(contentType: string, bytes: Uint8Array): GatewayFormPart[] | null {
  const boundary = /^multipart\/form-data\b.*?boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!boundary) return null;
  const mark = codes(`--${boundary[1] ?? boundary[2]}`);
  const parts: GatewayFormPart[] = [];
  let at = indexOfBytes(bytes, mark, 0);
  while (at >= 0) {
    const start = at + mark.length + 2; // the line break after the boundary, or the closing "--"
    const next = indexOfBytes(bytes, [13, 10, ...mark], start - 2);
    if (next < 0) break;
    const head = indexOfBytes(bytes, [13, 10, 13, 10], start);
    if (head >= 0 && head < next) {
      const headers = decodeUtf8(bytes.subarray(start, head));
      const name = /\bname="([^"]*)"/i.exec(headers)?.[1];
      const filename = /\bfilename="([^"]*)"/i.exec(headers)?.[1];
      if (name) parts.push({ name, ...(filename ? { filename } : {}), bytes: bytes.slice(head + 4, next) });
    }
    at = next + 2;
  }
  return parts;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64FromBytes(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out.push(
      BASE64[n >> 18] +
        BASE64[(n >> 12) & 63] +
        (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '=') +
        (i + 2 < bytes.length ? BASE64[n & 63] : '=')
    );
  }
  return out.join('');
}

// ─── The request ─────────────────────────────────────────────────────────────

/** Which type each OpenAI path asks for. */
const ROUTE_TYPE: Record<Exclude<GatewayRunRoute, 'run'>, EngineType> = {
  chat: 'chat',
  embeddings: 'embed',
  rerank: 'rerank',
  images: 'image',
  transcriptions: 'stt',
  speech: 'tts'
};

function formFields(request: GatewayHttpRequest): Read<Fields> {
  const parts = readGatewayForm(request.headers['content-type'] ?? '', request.bytes);
  if (!parts) return bad('The body is not multipart/form-data.');
  const fields: Fields = {};
  for (const part of parts) {
    if (part.name === 'file') {
      fields.audio = base64FromBytes(part.bytes);
      if (part.filename) fields.filename = part.filename;
    } else fields[part.name] = decodeUtf8(part.bytes);
  }
  return good(fields);
}

function jsonFields(body: string): Read<Fields> {
  try {
    const json: unknown = JSON.parse(body);
    return isFields(json) ? good(json) : bad('The body is not a JSON object.');
  } catch {
    return bad('The body is not JSON.');
  }
}

/** Any request that runs a model, as the one shape every engine is asked in. */
export function readGatewayRun(route: GatewayRunRoute, request: GatewayHttpRequest): Read<EngineRequest> {
  const read = /^multipart\//i.test(request.headers['content-type'] ?? '')
    ? formFields(request)
    : jsonFields(request.body);
  if (!read.ok) return read;
  let body = read.value;
  // A run sent as a form: the request in `request`, its recording in `file`.
  if (route === 'run' && typeof body.request === 'string') {
    const asked = jsonFields(body.request);
    if (!asked.ok) return asked;
    const { audio, filename } = body;
    body = {
      ...asked.value,
      input: { ...(filename ? { filename } : {}), ...(isFields(asked.value.input) ? asked.value.input : {}), audio }
    };
  }
  if (route !== 'run') {
    return good({
      type: ROUTE_TYPE[route],
      model: text(body.model) ?? '',
      input: body,
      ...(body.stream === true ? { stream: true } : {})
    });
  }
  const type = body.type as EngineType;
  if (!ENGINE_TYPES.includes(type)) return bad(`"type" must be one of: ${ENGINE_TYPES.join(', ')}.`);
  if (!isFields(body.input)) return bad('Send what to run in "input".');
  return good({
    type,
    model: text(body.model) ?? '',
    ...(text(body.engine) ? { engine: body.engine as EngineRuntime } : {}),
    ...(text(body.device) ? { device: body.device as EngineDevice } : {}),
    ...(isFields(body.provider) ? { provider: body.provider as ProviderPrefs } : {}),
    input: { ...(isFields(body.params) ? body.params : {}), ...body.input },
    ...(body.stream === true || body.input.stream === true ? { stream: true } : {})
  });
}

// ─── Each type's input ───────────────────────────────────────────────────────

/** Texts in one embeddings or reranking request. A phone runs them one after another. */
const MAX_TEXTS = 256;

export function readEmbedInput(input: Fields): Read<string[]> {
  const texts = typeof input.input === 'string' ? [input.input] : input.input;
  if (!Array.isArray(texts) || !texts.length || !texts.every(item => text(item)))
    return bad('Send text, or a list of texts, in "input".');
  return texts.length > MAX_TEXTS ? bad(`Send at most ${MAX_TEXTS} texts at once.`) : good(texts as string[]);
}

export function readRerankInput(input: Fields): Read<{ query: string; documents: string[]; topN?: number }> {
  const query = text(input.query);
  if (!query) return bad('Send the question in "query".');
  const documents = Array.isArray(input.documents)
    ? input.documents.map(item => text(isFields(item) ? item.text : item))
    : [];
  if (!documents.length || documents.some(item => !item)) return bad('Send the texts to rank in "documents".');
  if (documents.length > MAX_TEXTS) return bad(`Send at most ${MAX_TEXTS} documents at once.`);
  return good({ query, documents: documents as string[], topN: positive(input.top_n) });
}

export interface GatewayImageInput {
  prompt: string;
  negativePrompt?: string;
  /** Pixels on each side. Absent: the size the person chose. */
  size?: { width: number; height: number };
  steps?: number;
  guidance?: number;
  seed?: number;
}

export function readImageInput(input: Fields): Read<GatewayImageInput> {
  const prompt = text(input.prompt);
  if (!prompt) return bad('Describe the picture in "prompt".');
  if (input.n !== undefined && input.n !== 1) return bad('This Gateway makes one picture at a time.');
  const asked = text(input.size);
  const size = asked && asked !== 'auto' ? /^(\d+)x(\d+)$/.exec(asked) : null;
  if (asked && asked !== 'auto' && !size) return bad('"size" is written like 512x512.');
  return good({
    prompt,
    negativePrompt: text(input.negative_prompt),
    ...(size ? { size: { width: Number(size[1]), height: Number(size[2]) } } : {}),
    steps: positive(input.steps),
    guidance: positive(input.guidance ?? input.cfg_scale),
    seed: typeof input.seed === 'number' && Number.isInteger(input.seed) ? input.seed : undefined
  });
}

export interface GatewayVideoInput extends Omit<GatewayImageInput, 'size'> {
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
}

export function readVideoInput(input: Fields): Read<GatewayVideoInput> {
  if (!text(input.prompt)) return bad('Describe the clip in "prompt".');
  if (input.image || input.references || input.init_image) return bad('This Gateway makes a clip from words only.');
  const picture = readImageInput(input);
  if (!picture.ok) return picture;
  const { size, ...rest } = picture.value;
  return good({
    ...rest,
    width: size?.width ?? positive(input.width),
    height: size?.height ?? positive(input.height),
    frames: positive(input.frames),
    fps: positive(input.fps)
  });
}

export interface GatewayAudioInput {
  /** Base64, whatever the file's format. */
  audio: string;
  /** The file name's ending, in lower case: wav, mp3... */
  extension: string;
  language?: string;
  plainText: boolean;
}

export function readAudioInput(input: Fields): Read<GatewayAudioInput> {
  const sent = text(input.audio) ?? text(input.file);
  if (!sent) return bad('Send a recording: a form upload in "file", or base64 in "audio".');
  const data = /^data:audio\/([a-z0-9.+-]+)(?:[^a-z0-9.+,-][^,]*)?,/i.exec(sent);
  const audio = sent.startsWith('data:') ? sent.slice(sent.indexOf(',') + 1) : sent;
  if (!/^[A-Za-z0-9+/\s]+=*\s*$/.test(audio.slice(0, 1024))) return bad('The recording is not base64.');
  const named = /\.([a-z0-9]{2,5})$/i.exec(text(input.filename) ?? '')?.[1];
  return good({
    audio,
    extension: (named ?? data?.[1].replace(/^x-/, '').replace('mpeg', 'mp3') ?? 'wav').toLowerCase(),
    language: text(input.language),
    plainText: input.response_format === 'text'
  });
}

export function readSpeechInput(input: Fields): Read<{ text: string; voice?: string }> {
  const words = text(input.input) ?? text(input.text);
  if (!words) return bad('Send the words to speak in "input".');
  const format = text(input.response_format);
  if (format && format !== 'wav')
    return bad('This Gateway speaks as WAV. Send "response_format": "wav", or leave it out.');
  return good({ text: words, voice: text(input.voice) });
}

// ─── Where it runs ───────────────────────────────────────────────────────────

/** The engine and chip a host will use for a type: a phone has one chosen model for each. */
export interface GatewayPlace {
  runtime: EngineRuntime;
  device: EngineDevice;
}

export type GatewayPlacement = { ok: true; moved: EngineRanOn['fallback_from'] } | { ok: false; reason: string };

const named = ({ runtime, device }: Partial<GatewayPlace>): string => [runtime, device].filter(Boolean).join(' on ');

/**
 * A request's engine and device against the one place this host runs that type. A pin the host cannot keep
 * is refused, never quietly moved; a preference it cannot keep is named in the reply (`fallback_from`).
 */
export function gatewayPlacement(request: EngineRequest, place: GatewayPlace): GatewayPlacement {
  const { engine, device, provider = {} } = request;
  const says = `This device runs it with ${named(place)}.`;
  if (provider.only?.length && !provider.only.includes(place.runtime))
    return { ok: false, reason: `Only ${provider.only.join(', ')} was allowed. ${says}` };
  if (provider.ignore?.includes(place.runtime)) return { ok: false, reason: `${place.runtime} was ruled out. ${says}` };
  const pinned = engine !== undefined || device !== undefined;
  const wanted: GatewayPlace = {
    runtime: engine ?? provider.order?.[0] ?? place.runtime,
    device: device ?? provider.prefer_devices?.[0] ?? place.device
  };
  if (wanted.runtime === place.runtime && wanted.device === place.device) return { ok: true, moved: [] };
  if (pinned && provider.allow_fallbacks !== true)
    return { ok: false, reason: `This request is pinned to ${named({ runtime: engine, device })}. ${says}` };
  return { ok: true, moved: [{ ...wanted, reason: says }] };
}

/** Where a finished run happened. `ran` is what the engine reported; one that does not say is "unknown". */
export function gatewayRanOn(
  place: GatewayPlace,
  moved: EngineRanOn['fallback_from'],
  ran: EngineRanOn['device'] = place.device
): EngineRanOn {
  const [first] = moved;
  const engineMoved = ran !== 'unknown' && ran !== place.device;
  return {
    runtime: place.runtime,
    device: ran,
    planned: first ? { runtime: first.runtime, device: first.device } : { ...place },
    fallback_from: engineMoved ? [...moved, { ...place, reason: `The engine ran it on ${ran}.` }] : moved
  };
}

/** The same record as headers, for a reply that is not JSON. The desktop sends the same names. */
export function gatewayRanHeaders(ran: EngineRanOn): Record<string, string> {
  const [moved] = ran.fallback_from;
  return {
    'x-ogai-ran-runtime': ran.runtime,
    'x-ogai-ran-device': ran.device,
    ...(moved
      ? {
          'x-ogai-fallback-from': `${moved.runtime}/${moved.device}`,
          'x-ogai-fallback-reason': moved.reason.replace(/[^\x20-\x7e]/g, '?')
        }
      : {}),
    ...(ran.queued_ms !== undefined ? { 'x-ogai-queued-ms': String(Math.round(ran.queued_ms)) } : {}),
    ...(ran.slot !== undefined ? { 'x-ogai-slot': String(ran.slot) } : {})
  };
}

// ─── Replies, in the OpenAI shapes ───────────────────────────────────────────

export function gatewayEmbeddings(model: string, vectors: number[][], ranOn: EngineRanOn) {
  return {
    object: 'list',
    model,
    data: vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
    ran_on: ranOn
  };
}

export function gatewayRerank(model: string, results: { index: number; score: number }[], ranOn: EngineRanOn) {
  return {
    object: 'list',
    model,
    results: results.map(({ index, score }) => ({ index, relevance_score: score })),
    ran_on: ranOn
  };
}

/** A picture or a clip, in the reply itself. */
export function gatewayMedia(reply: {
  model: string;
  created: number;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  seed?: number;
  ranOn: EngineRanOn;
}) {
  return {
    created: reply.created,
    model: reply.model,
    size: `${reply.width}x${reply.height}`,
    data: [
      { b64_json: reply.base64, mime_type: reply.mimeType, ...(reply.seed === undefined ? {} : { seed: reply.seed }) }
    ],
    ran_on: reply.ranOn
  };
}

/** 16-bit mono PCM WAV: what a phone's speech engines make and its transcribers read. */
export function wavFromSamples(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const word = (at: number, value: string): void => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  word(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), true);
  }
  return bytes;
}
