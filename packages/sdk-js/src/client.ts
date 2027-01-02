import type {
  LoadedModel,
  LoadProgress,
  LoadSettings,
  MediaProgress,
  OcrInput,
  PullProgress,
  StoppedModel,
  TogetherPlan
} from '@ogai/router';
import { ConnectionError, errorFrom } from './errors';

/** @ogai/router's GATEWAY_DEFAULT_PORT, kept as a literal so the SDK has no runtime dependency. */
const GATEWAY_DEFAULT_PORT = 17878;
import { Silence } from './silence';
import { ChatStream, sseData } from './stream';
import type {
  EngineType,
  ImageInput,
  Message,
  ModelEntry,
  RanOn,
  ReplyByType,
  RerankInput,
  Routing,
  RunRequest,
  SttInput,
  TtsInput,
  VideoInput
} from './types';

/** Where `npx ogai-e` listens: @ogai/router's GATEWAY_DEFAULT_PORT. */
export const DEFAULT_BASE_URL = `http://127.0.0.1:${GATEWAY_DEFAULT_PORT}`;
/** Where the Off Grid AI app's local API listens. Tried next when nothing answers on the first. */
export const APP_BASE_URL = 'http://127.0.0.1:7878';

export interface OgaiOptions {
  /**
   * The server's address. A trailing /v1 is fine. Default: OGAI_BASE_URL; without it, `npx ogai-e` on
   * http://127.0.0.1:17878, then the Off Grid AI app on http://127.0.0.1:7878, whichever answers first.
   */
  baseURL?: string;
  /** The key the app made for you. Default: OGAI_API_KEY. Leave out when the server needs none. */
  apiKey?: string;
  /**
   * Give up once the server has been silent this long. A reply that keeps coming is never cut off, however long it is.
   * Default: 10 minutes, since a first image or a cold model can take a while. 0 waits forever.
   */
  timeoutMs?: number;
  /** Your own fetch, for a proxy or a test. Default: the runtime's global fetch. */
  fetch?: typeof fetch;
  /** Headers sent with every request. */
  headers?: Record<string, string>;
}

export interface CallOptions {
  signal?: AbortSignal;
  /** Give up once the server has been silent this long, for this call only. */
  timeoutMs?: number;
}

/** A request to pass on as it is. */
export interface PassOptions extends CallOptions {
  method?: string;
  /** Sent as it is, as JSON. */
  body?: string;
}

/** Follow a load as it happens. */
export interface LoadOptions extends CallOptions {
  onProgress?: (progress: LoadProgress) => void;
}

/** Follow what a model needs as it arrives. */
export interface PullOptions extends CallOptions {
  onProgress?: (progress: PullProgress) => void;
}

/** Follow a picture or a clip as it is made. */
export interface RunOptions extends CallOptions {
  /** Called with each step and how the picture or clip looks so far. */
  onProgress?: (progress: MediaProgress) => void;
}

/** Follow a voice as it speaks. */
export interface SpeakOptions extends CallOptions {
  /** Called with each part as soon as it is spoken, the first sentence first. Each is a WAV file, ready to play. */
  onPart?: (audio: Uint8Array, part: { index: number; count: number }) => void;
}

/** Model and routing for the short helpers: `ogai.chat("hi", { model: "lfm3", device: "metal" })`. */
export type HelperOptions = Routing & CallOptions & { model?: string; params?: Record<string, unknown> };

function env(name: string): string | undefined {
  const g = globalThis as {
    process?: { env?: Record<string, string | undefined> };
    Deno?: { env?: { get(k: string): string | undefined } };
  };
  try {
    return g.process?.env?.[name] ?? g.Deno?.env?.get(name);
  } catch {
    return undefined; // Deno without --allow-env
  }
}

function fromBase64(b64: string): Uint8Array {
  const raw = atob(b64.replace(/^data:[^,]*,/, ''));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** `ran_on` rebuilt from the x-ogai-* headers, for a reply that is not JSON (audio, the start of a stream). */
function ranOnFromHeaders(headers: Headers): RanOn | undefined {
  const runtime = headers.get('x-ogai-ran-runtime');
  const device = headers.get('x-ogai-ran-device');
  if (!runtime || !device) return undefined;
  const from = headers.get('x-ogai-fallback-from');
  const [fromRuntime, fromDevice]: (string | undefined)[] = from ? from.split('/') : [];
  const plannedRuntime = headers.get('x-ogai-planned-runtime') ?? fromRuntime ?? runtime;
  const plannedDevice = headers.get('x-ogai-planned-device') ?? fromDevice ?? device;
  return {
    runtime,
    device: device as RanOn['device'],
    planned: { runtime: plannedRuntime, device: plannedDevice as RanOn['planned']['device'] },
    fallback_from: from
      ? [
          {
            runtime: fromRuntime ?? runtime,
            device: fromDevice as RanOn['planned']['device'],
            reason: headers.get('x-ogai-fallback-reason') ?? ''
          }
        ]
      : []
  };
}

function toRequest<T extends EngineType>(
  type: T,
  input: RunRequest<T>['input'],
  opts: HelperOptions = {}
): RunRequest<T> {
  const { model, engine, device, provider, params } = opts;
  return {
    type,
    input,
    ...(model ? { model } : {}),
    ...(engine ? { engine } : {}),
    ...(device ? { device } : {}),
    ...(provider ? { provider } : {}),
    ...(params ? { params } : {})
  };
}

/** A request with a file in it, as the form it is sent in: the request itself, then the file. */
function formWith(request: RunRequest): FormData | undefined {
  const { audio, ...input } = request.input as Partial<SttInput>;
  if (!(audio instanceof Blob)) return undefined;
  const form = new FormData();
  form.append('request', JSON.stringify({ ...request, input }));
  form.append('file', audio, input.filename ?? 'audio.wav');
  return form;
}

/** Where a model of your own comes from. */
export interface PullSource {
  /** `org/repo:file.gguf` on Hugging Face, or an absolute path on the server's disk. */
  checkpoint?: string;
  /** The files of a model that comes in parts: `main`, and `mmproj` for one that reads pictures. */
  checkpoints?: Record<string, string>;
  /** What it can do, when the engine alone doesn't say: `vision`, `embeddings`, `reranking`, `image`, `video`... */
  labels?: string[];
  /** The engine that runs it: `llamacpp`, `litert`, `mlx`, `sd-cpp`, `whispercpp`... */
  recipe?: string;
  /** Other names the model goes by. They help to see that a GGUF and an MLX folder are the same model. */
  names?: string[];
}

/**
 * The OGAI-E client. One `run()` for every kind of AI, plus short helpers for each.
 *
 * ```ts
 * import { Ogai } from "@ogai/sdk";
 * const ogai = new Ogai();
 * const { text, ran_on } = await ogai.chat("Write a haiku about rain");
 * ```
 */
export class Ogai {
  /** The address in use. Without a set address it moves to the app's port once 17878 doesn't answer. */
  baseURL: string;
  private candidates: string[];
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly headers: Record<string, string>;

  constructor(options: OgaiOptions = {}) {
    const set = options.baseURL ?? env('OGAI_BASE_URL');
    const clean = (url: string) => {
      let out = url;
      while (out.endsWith('/')) out = out.slice(0, -1);
      return out.endsWith('/v1') ? out.slice(0, -3) : out;
    };
    this.candidates = set ? [clean(set)] : [DEFAULT_BASE_URL, APP_BASE_URL];
    this.baseURL = this.candidates[0]!;
    this.apiKey = options.apiKey ?? env('OGAI_API_KEY');
    this.timeoutMs = options.timeoutMs ?? 600_000;
    const g = globalThis as { fetch?: typeof fetch };
    const f = options.fetch ?? g.fetch;
    if (!f) throw new Error('No fetch here. Use Node 18 or newer, or pass { fetch }.');
    this.fetchFn = f.bind(globalThis);
    this.headers = options.headers ?? {};
  }

  // ─── The one call ─────────────────────────────────────────────────────────

  /** Run any kind of AI through `POST /v1/run`. The reply is typed by `type`, and always carries `ran_on`. */
  async run(request: RunRequest<'chat'> & { stream: true }, options?: CallOptions): Promise<ChatStream>;
  async run<T extends EngineType>(request: RunRequest<T>, options?: RunOptions): Promise<ReplyByType[T]>;
  async run<T extends EngineType>(
    request: RunRequest<T>,
    options: RunOptions = {}
  ): Promise<ReplyByType[T] | ChatStream> {
    if (request.stream && request.type !== 'chat')
      throw new Error('Streaming is for chat. To follow a picture or a clip, pass onProgress.');
    const { onProgress } = options;
    if (request.type === 'video' || (onProgress && request.type === 'image')) {
      const res = await this.send('POST', '/v1/run', { ...request, stream: true }, options);
      // A model on an engine that can't be followed answers once, when it is done.
      if (!(res.headers.get('content-type') ?? '').includes('text/event-stream'))
        return this.read(request.type, res, options);
      const what = request.type === 'image' ? 'picture' : 'clip';
      const made = await this.lastEvent<RawReply, MediaProgress>(res, options, onProgress, what);
      if (request.type === 'video' && typeof made.id === 'string') {
        const clip = await this.send('GET', `/v1/videos/${made.id}/content`, undefined, options);
        made.video = new Uint8Array(await clip.arrayBuffer());
      }
      return finish(request.type, made);
    }
    const res = await this.send('POST', '/v1/run', formWith(request) ?? request, options);
    return this.read(request.type, res, options);
  }

  /** A chat that streams: `for await (const words of (await ogai.stream("hi")).textStream()) ...` */
  async stream(prompt: string | Message[], options: HelperOptions = {}): Promise<ChatStream> {
    const req = toRequest('chat', { messages: messagesOf(prompt) }, options);
    return this.run({ ...req, stream: true }, options);
  }

  // ─── Helpers, one per kind ────────────────────────────────────────────────

  /** Ask a chat or vision model. A string is one user message. */
  chat(prompt: string | Message[], options: HelperOptions = {}): Promise<ReplyByType['chat']> {
    return this.run(toRequest('chat', { messages: messagesOf(prompt) }, options), options);
  }

  /** Turn text into vectors. `vectors[i]` belongs to the i-th text. */
  embed(input: string | string[], options: HelperOptions = {}): Promise<ReplyByType['embed']> {
    return this.run(toRequest('embed', { input }, options), options);
  }

  /** Order documents by how well they answer a question. */
  rerank(
    query: string,
    documents: RerankInput['documents'],
    options: HelperOptions & { topN?: number } = {}
  ): Promise<ReplyByType['rerank']> {
    const input: RerankInput = { query, documents, ...(options.topN ? { top_n: options.topN } : {}) };
    return this.run(toRequest('rerank', input, options), options);
  }

  /** Let a small model decide: it picks one of `labels`, and scores each. `items[0]` is its pick. */
  label(
    question: string,
    labels: string[],
    options: HelperOptions & { text?: string } = {}
  ): Promise<ReplyByType['label']> {
    const { text } = options;
    return this.run(toRequest('label', { question, labels, ...(text ? { text } : {}) }, options), options);
  }

  /** Read the words in a picture or a PDF, with where each stands. Without a model the best reader here reads it. */
  ocr(input: OcrInput, options: HelperOptions = {}): Promise<ReplyByType['ocr']> {
    return this.run(toRequest('ocr', input, options), options);
  }

  /** Make a picture. `image` holds its bytes, ready to write to a file. */
  image(
    prompt: string,
    options: HelperOptions & RunOptions & Omit<ImageInput, 'prompt'> = {}
  ): Promise<ReplyByType['image']> {
    const { model, engine, device, provider, params, signal, timeoutMs, onProgress, ...rest } = options;
    return this.run(toRequest('image', { prompt, ...rest }, { model, engine, device, provider, params }), {
      signal,
      timeoutMs,
      onProgress
    });
  }

  /** Make a picture larger with an upscaler model. `model` is its file on the server's computer. */
  async upscale(picture: Uint8Array, model: string, options: CallOptions = {}): Promise<Uint8Array> {
    const body = { image: toBase64(picture), model };
    const res = await this.send('POST', '/v1/images/upscale', body, options);
    return fromBase64(((await res.json()) as { b64_json: string }).b64_json);
  }

  /** Make a short clip. `video` holds its bytes, ready to write to a file of the type `mime_type` says. */
  video(
    prompt: string,
    options: HelperOptions & RunOptions & Omit<VideoInput, 'prompt'> = {}
  ): Promise<ReplyByType['video']> {
    const { model, engine, device, provider, params, signal, timeoutMs, onProgress, ...rest } = options;
    return this.run(toRequest('video', { prompt, ...rest }, { model, engine, device, provider, params }), {
      signal,
      timeoutMs,
      onProgress
    });
  }

  /** Turn a recording into text. Pass the file, or its bytes, and its name, so the format is known. */
  transcribe(
    audio: Uint8Array | ArrayBuffer | Blob,
    options: HelperOptions & Pick<SttInput, 'filename' | 'language' | 'prompt' | 'timestamps' | 'skip_silence'> = {}
  ): Promise<ReplyByType['stt']> {
    const { model, engine, device, provider, params, signal, timeoutMs, filename = 'audio.wav', ...rest } = options;
    const input = { ...rest, audio: audio instanceof Blob ? audio : toBase64(new Uint8Array(audio)), filename };
    return this.run(toRequest('stt', input, { model, engine, device, provider, params }), { signal, timeoutMs });
  }

  /** Speak words aloud. `audio` is a WAV file. With `onPart` you can play the first sentence while the rest is made. */
  async speak(
    text: string,
    options: HelperOptions & SpeakOptions & Omit<TtsInput, 'input'> = {}
  ): Promise<ReplyByType['tts']> {
    const { model, engine, device, provider, params, signal, timeoutMs, onPart, ...rest } = options;
    const request = toRequest('tts', { input: text, ...rest }, { model, engine, device, provider, params });
    const call = { signal, timeoutMs };
    if (!onPart) return this.run(request, call);
    const res = await this.send('POST', '/v1/run', { ...request, stream: true }, call);
    // A server that speaks only whole answers sends the sound itself.
    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const whole = (await this.read('tts', res, call)) as ReplyByType['tts'];
      onPart(whole.audio, { index: 0, count: 1 });
      return whole;
    }
    type Part = { audio: string; index: number; count: number };
    const heard = ({ audio, index, count }: Part): void => onPart(fromBase64(audio), { index, count });
    return finish('tts', await this.lastEvent<RawReply, Part>(res, call, heard, 'speech'));
  }

  /** Every model the server can run, with its type. */
  async models(options: CallOptions = {}): Promise<ModelEntry[]> {
    const res = await this.send('GET', '/v1/models', undefined, options);
    const body = (await res.json()) as { data?: ModelEntry[] };
    return body.data ?? [];
  }

  /**
   * Get a model ready ahead of time. A catalog name downloads it. With `checkpoint` and `recipe` it adds one of your
   * own: `org/repo:file.gguf` on Hugging Face, or the path of a file already on the server's disk.
   */
  async pull(model: string, source: PullSource = {}, options: PullOptions = {}): Promise<void> {
    await this.follow<unknown, PullProgress>('pull', { model, ...source }, options, options.onProgress);
  }

  /**
   * Load a model now, set up your way, and learn where it landed. Without a `device` it goes on the best chip that can
   * hold it, and `fallback_from` says why any better one could not. The settings stay with the model, so it comes back
   * the same after a restart. A model you never load like this gets the engine's own choices on its first request.
   */
  async load(model: string, settings: LoadSettings = {}, options: LoadOptions = {}): Promise<LoadedModel> {
    const { loaded } = await this.follow<{ loaded: LoadedModel }, LoadProgress>(
      'load',
      { model, ...settings },
      options,
      options.onProgress
    );
    return loaded;
  }

  /**
   * Make a model's first load quick, before anyone waits for it. Nothing is loaded, and it returns at once. On a computer
   * with an Intel NPU the model is compiled for it, which takes minutes; give the settings you will load it with.
   */
  async prepare(model: string, settings: LoadSettings = {}, options: CallOptions = {}): Promise<void> {
    await this.send('POST', '/v1/models/prepare', { model, ...settings }, options);
  }

  /**
   * Which copy of a chat model `run` would use. A model that is here as a GGUF and as an MLX folder has two, and the one
   * that was faster on this Mac runs. With `time` a pair nobody has timed yet is timed in the background: the GGUF has
   * to be loaded for that. `gguf` and `mlx` name the pair, when there is one.
   */
  async copyToRun(
    model: string,
    { time, ...options }: CallOptions & { time?: boolean } = {}
  ): Promise<{ model: string; gguf?: string; mlx?: string }> {
    const res = await this.send('POST', '/v1/models/copy', { model, time }, options);
    return (await res.json()) as { model: string; gguf?: string; mlx?: string };
  }

  /**
   * How several llama.cpp models load so that they all stay in memory, and whether they fit. Nothing loads: give each
   * model's `settings` to `load`. Models you already keep loaded are counted, and so are the cores they share.
   */
  async planTogether(
    models: string[],
    { context, ...options }: CallOptions & { context?: number } = {}
  ): Promise<TogetherPlan> {
    const res = await this.send('POST', '/v1/models/plan', { models, context }, options);
    return (await res.json()) as TogetherPlan;
  }

  /** The models in memory now, with the chip each one is on and how it is set up. */
  async loaded(options: CallOptions = {}): Promise<LoadedModel[]> {
    const res = await this.send('GET', '/v1/models/loaded', undefined, options);
    return ((await res.json()) as { data: LoadedModel[] }).data;
  }

  /** Give a model's memory back, or every model's when you name none. It loads again on its next request. */
  async unload(model?: string, options: CallOptions = {}): Promise<void> {
    await this.send('POST', '/v1/models/unload', model ? { model } : {}, options);
  }

  /**
   * Every model whose engine stops on its own, as it happens. Ends when `signal` aborts, or throws when the server goes
   * away. Silence alone is not the server going away: a laptop that slept finds this connection quiet for hours and
   * every model still loaded. So the server is asked now and then, and only its own silence ends this.
   */
  async *stopped({ signal }: { signal?: AbortSignal } = {}): AsyncGenerator<StoppedModel> {
    const gone = new AbortController();
    const asking =
      this.timeoutMs > 0 && Number.isFinite(this.timeoutMs)
        ? setInterval(() => void this.health().catch((error: unknown) => gone.abort(error)), this.timeoutMs)
        : undefined;
    const until = signal ? anySignal([signal, gone.signal]) : gone.signal;
    // A caller that takes one and leaves never reaches `finally`: aborting ends the asking, and asking keeps no program open.
    until.addEventListener('abort', () => clearInterval(asking), { once: true });
    (asking as { unref?: () => void } | undefined)?.unref?.();
    try {
      const res = await this.send('GET', '/v1/events', undefined, { signal: until, timeoutMs: 0 });
      if (!res.body) throw new Error('The server sent a stream with no body.');
      for await (const data of sseData(res.body, until)) yield (JSON.parse(data) as { stopped: StoppedModel }).stopped;
    } catch (error) {
      throw gone.signal.aborted && !signal?.aborted ? gone.signal.reason : error;
    } finally {
      clearInterval(asking);
    }
    if (!signal?.aborted) throw gone.signal.reason ?? new ConnectionError(`${this.baseURL} stopped answering.`);
  }

  /**
   * Run a llama.cpp model on a prompt you wrote yourself, with no chat template: llama-server's own `/completion`, with
   * its `grammar`, `n_probs` and the rest. The model has to be loaded.
   */
  complete<Reply = { content: string }>(
    model: string,
    body: { prompt: unknown; [setting: string]: unknown },
    options: CallOptions = {}
  ): Promise<Reply> {
    return this.engineCall('/completion', { model, ...body }, options);
  }

  /** The prompt a loaded llama.cpp model gets for these messages, after its own chat template. */
  async renderPrompt(
    model: string,
    body: { messages: Message[]; [setting: string]: unknown },
    options: CallOptions = {}
  ): Promise<string> {
    return (await this.engineCall<{ prompt: string }>('/apply-template', { model, ...body }, options)).prompt;
  }

  /**
   * Any route of the API, with its reply exactly as it comes, whatever its status: for an app that passes other
   * programs' requests on. It takes as long as it takes, unless `timeoutMs` limits how long the server may be silent.
   */
  pass(path: string, { method = 'GET', body, ...options }: PassOptions = {}): Promise<Response> {
    const type = body === undefined ? undefined : 'application/json';
    return this.found(() => this.reach(method, path, { body, type }, { timeoutMs: 0, ...options }));
  }

  /** Is the server up, and what can it do? Needs no key. */
  async health(options: CallOptions = {}): Promise<Record<string, unknown>> {
    const res = await this.send('GET', '/health', undefined, options);
    return (await res.json()) as Record<string, unknown>;
  }

  // ─── The wire ─────────────────────────────────────────────────────────────

  private send(method: string, path: string, body: unknown, options: CallOptions): Promise<Response> {
    return this.found(() => this.sendOnce(method, path, body, options));
  }

  /** Ask the address in use, and the next one when nothing answers there. */
  private async found(ask: () => Promise<Response>): Promise<Response> {
    for (;;) {
      try {
        return await ask();
      } catch (err) {
        if (!(err instanceof ConnectionError) || err.message.startsWith('No answer') || this.candidates.length < 2)
          throw err;
        this.candidates.shift();
        this.baseURL = this.candidates[0]!;
      }
    }
  }

  private async engineCall<Reply>(path: string, body: object, options: CallOptions): Promise<Reply> {
    return (await (await this.send('POST', path, body, options)).json()) as Reply;
  }

  /** Work that can take many minutes: the server says it is still there while it runs, and its last event is the result. */
  private async follow<Result, Progress>(
    work: 'pull' | 'load',
    body: { model: string },
    options: CallOptions,
    onProgress?: (progress: Progress) => void
  ): Promise<Result> {
    const res = await this.send('POST', `/v1/models/${work}`, { ...body, stream: true }, options);
    return this.lastEvent<Result, Progress>(res, options, onProgress, `${work} of ${body.model}`);
  }

  /** Read a stream of `{progress}` events to its last one, which is the result or the error. */
  private async lastEvent<Result, Progress>(
    res: Response,
    options: CallOptions,
    onProgress: ((progress: Progress) => void) | undefined,
    what: string
  ): Promise<Result> {
    if (!res.body) throw new Error('The server sent a stream with no body.');
    for await (const data of sseData(res.body, options.signal)) {
      const event = JSON.parse(data) as { progress?: Progress; error?: unknown; status?: number };
      if (event.error) throw errorFrom(event.status ?? 500, event);
      if (!event.progress) return event as Result;
      onProgress?.(event.progress);
    }
    options.signal?.throwIfAborted();
    throw new ConnectionError(`The server stopped during the ${what}.`);
  }

  private async sendOnce(method: string, path: string, body: unknown, options: CallOptions): Promise<Response> {
    // A form names its own type, with the boundary in it.
    const sent =
      body === undefined || body instanceof FormData
        ? { body }
        : { body: JSON.stringify(body), type: 'application/json' };
    const res = await this.reach(method, path, sent, options);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      throw errorFrom(res.status, parsed, text);
    }
    return res;
  }

  /** One request and its reply, whatever its status. Rejects when nothing answers, or not in time. */
  private async reach(
    method: string,
    path: string,
    { body, type }: { body?: string | FormData; type?: string },
    options: CallOptions
  ): Promise<Response> {
    const limit = options.timeoutMs ?? this.timeoutMs;
    const silence = new Silence(limit, () => new ConnectionError(`No answer from ${this.baseURL} in time.`));
    const signal = options.signal ? anySignal([options.signal, silence.signal]) : silence.signal;
    const headers: Record<string, string> = { accept: 'application/json, text/event-stream, */*', ...this.headers };
    if (type) headers['content-type'] = type;
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    try {
      const sent = this.fetchFn(`${this.baseURL}${path}`, { method, headers, body, signal });
      return silence.watch(await silence.during(sent));
    } catch (cause) {
      if (options.signal?.aborted) throw cause;
      if (silence.signal.aborted) throw silence.signal.reason;
      if (ranOutOfTime(cause)) throw new ConnectionError(`No answer from ${this.baseURL} in time.`, cause);
      throw new ConnectionError(
        `Nothing is answering at ${this.baseURL}. Run \`npx ogai-e\`, or open Off Grid AI, then try again.`,
        cause
      );
    }
  }

  private async read<T extends EngineType>(
    type: T,
    res: Response,
    options: CallOptions
  ): Promise<ReplyByType[T] | ChatStream> {
    const contentType = res.headers.get('content-type') ?? '';
    const headerRanOn = ranOnFromHeaders(res.headers);
    if (contentType.includes('text/event-stream')) {
      if (!res.body) throw new Error('The server sent a stream with no body.');
      return new ChatStream(res.body, headerRanOn, options.signal);
    }
    if (!contentType.includes('json')) {
      const audio = new Uint8Array(await res.arrayBuffer());
      return { audio, contentType, ran_on: headerRanOn } as ReplyByType[T];
    }
    const body = (await res.json()) as RawReply;
    body.ran_on ??= headerRanOn;
    return finish(type, body);
  }
}

/** Node's own fetch stops waiting after five minutes. The server is there, so asking another address is no help. */
function ranOutOfTime(error: unknown): boolean {
  const { cause } = error as { cause?: { code?: string } };
  return cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
}

/** A JSON reply with the fields the SDK reads for you. */
function finish<T extends EngineType>(type: T, body: RawReply): ReplyByType[T] {
  if (type === 'chat') {
    const said = body.choices?.[0]?.message;
    body.text = said?.content ?? '';
    if (said?.reasoning_content) body.reasoning = said.reasoning_content;
  }
  if (type === 'embed') body.vectors = (body.data ?? []).map(d => d.embedding ?? []);
  if (type === 'image') {
    const first = body.data?.[0]?.b64_json;
    body.image = typeof first === 'string' ? fromBase64(first) : new Uint8Array();
  }
  if (type === 'tts' && typeof body.audio === 'string') body.audio = fromBase64(body.audio);
  return body as unknown as ReplyByType[T];
}

/** A JSON reply as it arrives, before the SDK adds its read-for-you fields. */
interface RawReply {
  ran_on?: RanOn;
  choices?: { message?: { content?: string; reasoning_content?: string } }[];
  data?: { embedding?: number[]; b64_json?: string }[];
  audio?: unknown;
  [key: string]: unknown;
}

function messagesOf(prompt: string | Message[]): Message[] {
  return typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : prompt;
}

function toBase64(bytes: Uint8Array): string {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any) return any(signals);
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) return AbortSignal.abort(s.reason);
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}
