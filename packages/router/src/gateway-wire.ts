/**
 * The wire a device's Gateway speaks: plain HTTP/1.1 carrying the OpenAI-compatible API that other
 * apps and devices already know. Written once here, so the phone and anything else that serves a
 * model read requests and write replies the same way. The socket and the model belong to the app.
 *
 * Every reply closes its connection. A client opens one per request, which keeps the server free of
 * keep-alive bookkeeping on a phone.
 */
import type { EngineType } from './engine/contract';
import type { EngineRanOn } from './engine/hosts';

/** Where a Gateway listens unless the person picks another port. The desktop uses the same one. */
export const GATEWAY_DEFAULT_PORT = 17878;

/** The largest request a Gateway reads. A chat with a long history fits; a stray upload does not. */
export const GATEWAY_MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface GatewayHttpRequest {
  method: string;
  /** The path without its query string. */
  path: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  /** The body as text. Empty for a form upload, whose bytes are not text. */
  body: string;
  bytes: Uint8Array;
}

export type GatewayParse =
  | { state: 'incomplete' }
  | { state: 'too-large' }
  | { state: 'bad'; reason: string }
  | { state: 'ok'; request: GatewayHttpRequest };

const CR = 13;
const LF = 10;

function headerEnd(bytes: Uint8Array): number {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === CR && bytes[i + 1] === LF && bytes[i + 2] === CR && bytes[i + 3] === LF) return i;
  }
  return -1;
}

function ascii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** UTF-8 to text. A broken sequence becomes U+FFFD rather than failing the request. */
export function decodeUtf8(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let cp = 0xfffd;
    let size = 1;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b < 0xe0) size = 2;
    else if (b >= 0xe0 && b < 0xf0) size = 3;
    else if (b >= 0xf0 && b < 0xf5) size = 4;
    if (size > 1) {
      let value = b & (0xff >> (size + 1));
      let ok = i + size <= bytes.length;
      for (let k = 1; ok && k < size; k++) {
        const c = bytes[i + k];
        if ((c & 0xc0) !== 0x80) ok = false;
        else value = (value << 6) | (c & 0x3f);
      }
      if (ok) cp = value;
      else size = 1;
    }
    out += String.fromCodePoint(cp);
    i += size;
  }
  return out;
}

/** How many bytes the text takes as UTF-8, for Content-Length. */
export function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * Read one request from the bytes received so far. `incomplete` means wait for more data;
 * `too-large` and `bad` mean answer with an error and close.
 */
export function parseGatewayRequest(bytes: Uint8Array): GatewayParse {
  const end = headerEnd(bytes);
  if (end < 0) return bytes.length > 64 * 1024 ? { state: 'too-large' } : { state: 'incomplete' };
  const lines = ascii(bytes.subarray(0, end)).split('\r\n');
  const [method, target, version] = (lines[0] ?? '').split(' ');
  if (!method || !target || !version?.startsWith('HTTP/1.')) return { state: 'bad', reason: 'Not an HTTP/1 request.' };
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  if (headers['transfer-encoding']) return { state: 'bad', reason: 'Send the body with a Content-Length.' };
  const length = Number(headers['content-length'] ?? '0');
  if (!Number.isInteger(length) || length < 0) return { state: 'bad', reason: 'Content-Length is not a number.' };
  if (length > GATEWAY_MAX_BODY_BYTES) return { state: 'too-large' };
  const start = end + 4;
  if (bytes.length < start + length) return { state: 'incomplete' };
  const path = target.split('?')[0] || '/';
  const content = bytes.slice(start, start + length);
  const body = /^multipart\//i.test(headers['content-type'] ?? '') ? '' : decodeUtf8(content);
  return { state: 'ok', request: { method: method.toUpperCase(), path, headers, body, bytes: content } };
}

/** The endpoints that run a model. All but chat are read by `readGatewayRun` (gateway-run). */
const RUN_ROUTES = {
  '/v1/chat/completions': 'chat',
  '/v1/run': 'run',
  '/v1/embeddings': 'embeddings',
  '/v1/rerank': 'rerank',
  '/v1/images/generations': 'images',
  '/v1/audio/transcriptions': 'transcriptions',
  '/v1/audio/speech': 'speech'
} as const;
export type GatewayRunRoute = (typeof RUN_ROUTES)[keyof typeof RUN_ROUTES];
/** Every path a Gateway answers, for the "not found" reply. */
export const GATEWAY_PATHS: readonly string[] = ['/v1/models', ...Object.keys(RUN_ROUTES)];

export type GatewayRoute =
  'preflight' | 'health' | 'docs' | 'models' | GatewayRunRoute | 'not-found' | 'method-not-allowed';

/** Which endpoint a request is for. Only health, docs and preflight are open without a key. */
export function routeGatewayRequest(method: string, path: string): GatewayRoute {
  if (method === 'OPTIONS') return 'preflight';
  let end = path.length;
  while (path[end - 1] === '/') end -= 1;
  const p = path.slice(0, end) || '/';
  if (p === '/' || p === '/health') return method === 'GET' ? 'health' : 'method-not-allowed';
  if (p === '/docs') return method === 'GET' ? 'docs' : 'method-not-allowed';
  if (p === '/v1/models') return method === 'GET' ? 'models' : 'method-not-allowed';
  const run = Object.hasOwn(RUN_ROUTES, p) ? RUN_ROUTES[p as keyof typeof RUN_ROUTES] : undefined;
  if (run) return method === 'POST' ? run : 'method-not-allowed';
  return 'not-found';
}

/** Does the request carry this key as `Authorization: Bearer <key>`? Compared in constant time. */
export function gatewayBearerMatches(header: string | undefined, key: string): boolean {
  const given = header?.match(/^Bearer[ \t]+(\S+)$/i)?.[1];
  if (!given || !key) return false;
  let diff = given.length ^ key.length;
  for (let i = 0; i < key.length; i++)
    diff |= key.charCodeAt(i) ^ (given.charCodeAt(i % Math.max(given.length, 1)) || 0);
  return diff === 0;
}

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Payload Too Large',
  500: 'Internal Server Error',
  503: 'Service Unavailable'
};

const COMMON_HEADERS = [
  'Access-Control-Allow-Origin: *',
  'Access-Control-Allow-Headers: Authorization, Content-Type',
  'Access-Control-Allow-Methods: GET, POST, OPTIONS',
  'Connection: close'
];

/** A whole reply. A body that is not a string is sent as JSON. */
export function gatewayResponse(status: number, body?: unknown): string {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const type = typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
  return [
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'OK'}`,
    ...(text ? [`Content-Type: ${type}`] : []),
    `Content-Length: ${utf8Length(text)}`,
    ...COMMON_HEADERS,
    '',
    text
  ].join('\r\n');
}

/** The head of a reply whose body is bytes (a voice clip). The bytes follow it. */
export function gatewayBytesHead(contentType: string, length: number, headers: Record<string, string> = {}): string {
  return [
    'HTTP/1.1 200 OK',
    `Content-Type: ${contentType}`,
    `Content-Length: ${length}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    ...COMMON_HEADERS,
    '',
    ''
  ].join('\r\n');
}

/** The head of a streamed reply. Server-sent events follow until `GATEWAY_SSE_DONE`. */
export const GATEWAY_SSE_HEAD = [
  'HTTP/1.1 200 OK',
  'Content-Type: text/event-stream',
  'Cache-Control: no-cache',
  ...COMMON_HEADERS,
  '',
  ''
].join('\r\n');

export function gatewaySseEvent(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export const GATEWAY_SSE_DONE = 'data: [DONE]\n\n';

/** An OpenAI-shaped error body. */
export function gatewayError(
  message: string,
  type = 'invalid_request_error'
): { error: { message: string; type: string } } {
  return { error: { message, type } };
}

/** A picture sent inside a message. */
export interface GatewayPicture {
  mimeType: 'image/jpeg' | 'image/png';
  base64: string;
}

export interface GatewayChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Pictures the person's turn shows the model, in order. */
  images?: GatewayPicture[];
}

export type GatewayChatRequest =
  | { ok: true; model?: string; stream: boolean; maxTokens?: number; turns: GatewayChatTurn[] }
  | { ok: false; error: string };

/** A picture as OpenAI clients send it. Only the picture itself is taken: a web address is never fetched. */
function readPicture(part: Record<string, unknown>): GatewayPicture | string {
  const source = part.image_url;
  const url = typeof source === 'string' ? source : (source as Record<string, unknown> | null | undefined)?.url;
  const data = typeof url === 'string' ? /^data:([^;,]*);base64,/i.exec(url) : null;
  if (!data) return 'Send the picture itself, as a data:image/jpeg;base64 or data:image/png;base64 address.';
  const mimeType = data[1].toLowerCase().replace('image/jpg', 'image/jpeg');
  if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') return 'This Gateway takes JPEG and PNG pictures.';
  const base64 = (url as string).slice(data[0].length).replace(/\s+/g, '');
  return base64 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64) ? { mimeType, base64 } : 'The picture is not valid base64.';
}

/** One message's words and pictures, or why it is refused. */
function readContent(content: unknown): { text: string; images: GatewayPicture[] } | string {
  if (typeof content === 'string') return { text: content, images: [] };
  const refused = 'This Gateway takes text and pictures only.';
  if (!Array.isArray(content)) return refused;
  let text = '';
  const images: GatewayPicture[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') return refused;
    const p = part as Record<string, unknown>;
    if (p.type === 'image_url') {
      const picture = readPicture(p);
      if (typeof picture === 'string') return picture;
      images.push(picture);
    } else if (p.type === 'text' && typeof p.text === 'string') text += p.text;
    else return refused;
  }
  return { text, images };
}

/** Read a chat completion request. Text and pictures; a tool call is refused by name. */
export function readGatewayChatRequest(body: string): GatewayChatRequest {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: 'The body is not JSON.' };
  }
  return readGatewayChat(json);
}

/** The same, from a body that is already read: a /v1/run request carries the chat body as its input. */
export function readGatewayChat(json: unknown): GatewayChatRequest {
  if (!json || typeof json !== 'object') return { ok: false, error: 'The body is not a JSON object.' };
  const b = json as Record<string, unknown>;
  if (!Array.isArray(b.messages) || b.messages.length === 0) return { ok: false, error: 'Send at least one message.' };
  if (Array.isArray(b.tools) && b.tools.length > 0) return { ok: false, error: 'This Gateway does not run tools.' };
  const turns: GatewayChatTurn[] = [];
  for (const m of b.messages) {
    const msg = (m ?? {}) as Record<string, unknown>;
    const role = msg.role === 'developer' ? 'system' : msg.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      return { ok: false, error: `A message has a role this Gateway does not take: ${String(msg.role)}.` };
    }
    const read = readContent(msg.content);
    if (typeof read === 'string') return { ok: false, error: read };
    if (read.images.length && role !== 'user') return { ok: false, error: 'Only a user message can hold a picture.' };
    turns.push({ role, content: read.text, ...(read.images.length ? { images: read.images } : {}) });
  }
  const max = b.max_completion_tokens ?? b.max_tokens;
  return {
    ok: true,
    model: typeof b.model === 'string' ? b.model : undefined,
    stream: b.stream === true,
    maxTokens: typeof max === 'number' && max > 0 ? Math.floor(max) : undefined,
    turns
  };
}

export interface GatewayModelEntry {
  id: string;
  /** What the model does. Left out, it is a chat model. */
  type?: EngineType;
  /** In memory now. A model that is not loads on its first request. */
  loaded?: boolean;
  ownedBy?: string;
}

/** The word Off Grid AI apps already read in a model list for each type. */
const MODEL_KIND: Record<EngineType, string> = {
  chat: 'chat',
  embed: 'embedding',
  rerank: 'rerank',
  label: 'label',
  ocr: 'ocr',
  image: 'image',
  video: 'video',
  stt: 'transcription',
  tts: 'speech'
};

export function gatewayModelList(models: GatewayModelEntry[], created: number) {
  return {
    object: 'list',
    data: models.map(m => ({
      id: m.id,
      object: 'model',
      created,
      owned_by: m.ownedBy ?? 'off-grid-ai',
      ...(m.type ? { type: m.type, kind: MODEL_KIND[m.type] } : {}),
      ...(m.loaded === undefined ? {} : { loaded: m.loaded })
    }))
  };
}

export interface GatewayReply {
  id: string;
  model: string;
  /** Seconds since the epoch. */
  created: number;
}

export function gatewayChatCompletion(
  reply: GatewayReply & { content: string; reasoning?: string; finishReason: 'stop' | 'length'; ranOn?: EngineRanOn }
) {
  return {
    id: reply.id,
    object: 'chat.completion',
    created: reply.created,
    model: reply.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.content,
          ...(reply.reasoning ? { reasoning_content: reply.reasoning } : {})
        },
        finish_reason: reply.finishReason
      }
    ],
    ...(reply.ranOn ? { ran_on: reply.ranOn } : {})
  };
}

export function gatewayChatChunk(
  reply: GatewayReply & {
    delta: { role?: 'assistant'; content?: string; reasoning_content?: string };
    finishReason?: 'stop' | 'length';
    /** Where the reply ran, on its last chunk. */
    ranOn?: EngineRanOn;
  }
) {
  return {
    id: reply.id,
    object: 'chat.completion.chunk',
    created: reply.created,
    model: reply.model,
    choices: [{ index: 0, delta: reply.delta, finish_reason: reply.finishReason ?? null }],
    ...(reply.ranOn ? { ran_on: reply.ranOn } : {})
  };
}
