// Why a model did not load, read from what its engine wrote. llama-server says only "failed to start" to its host;
// the cause is in its log. Pure, so any host (the ogai-e server, a phone app) can use it on its engine's output.
// This is the one place that reads an engine's words: an app gets the code and the facts, and says it in its own.

export const LOAD_FAILURE_CODES = [
  'engine_outdated',
  'os_too_old',
  'out_of_memory',
  'gpu_unsupported',
  'gpu_fault',
  'speculation_unsupported',
  'missing_library',
  'port_in_use',
  'model_unsupported',
  'model_missing',
  'model_corrupt',
  'not_a_chat_model',
  'engine_start_failed',
  'model_load_unexplained'
] as const;
export type LoadFailureCode = (typeof LOAD_FAILURE_CODES)[number];

/** What the engine named, for a sentence of your own. Only what it said is here. */
export interface LoadFailureFacts {
  /** `engine_outdated`: the kind of model the engine does not know. */
  architecture?: string;
  /** `gpu_unsupported`: the Vulkan extension the graphics driver lacks. */
  extension?: string;
  /** `port_in_use`: the port another program has. */
  port?: number;
}

export interface LoadFailure {
  /** Stable, for code to branch on. */
  code: LoadFailureCode;
  facts: LoadFailureFacts;
  /** One or two plain sentences: what is wrong, and what to do about it. */
  reason: string;
}

interface Cause {
  code: LoadFailureCode;
  when: RegExp | readonly RegExp[];
  facts?: (log: string) => LoadFailureFacts;
  reason: (facts: LoadFailureFacts) => string;
}

/** A number the message calls a port, or one after the address in use. A line of code (`index.js:8812`) or a time
 *  (`12:34`) is neither. */
function portIn(log: string): number | undefined {
  const line = log.split('\n').find(said => /\b(?:address already in use|bind|listen)\b/i.test(said)) ?? '';
  const port =
    /\bport[\s:=]+(\d{2,5})\b/i.exec(log)?.[1] ?? /(?:\.\d{1,3}|localhost|::1?\]?):(\d{2,5})\b/i.exec(line)?.[1];
  return port ? Number(port) : undefined;
}

/** How every engine says its memory ran out, while it loads a model or answers: `out of memory`,
 *  `VK_ERROR_OUT_OF_DEVICE_MEMORY`, and the Vulkan engine's `vk::Device::allocateMemory: ErrorOutOfDeviceMemory`. */
const RAN_OUT = /failed to allocate|out[ _]?of[ _]?(?:(?:device|host|pool)[ _]?)?memory/i;

/** The engine's own words, matched most specific first. Nearly every failure also ends in "failed to load model", which
 *  says nothing about why: it comes last, and nobody is told to download gigabytes again for it. */
const CAUSES: readonly Cause[] = [
  {
    code: 'not_a_chat_model',
    when: /cannot be used as (?:the )?main model/i,
    reason: () => 'This file only works beside another model. Pick a chat model.'
  },
  {
    code: 'engine_outdated',
    when: /unknown model architecture|unsupported model architecture|unknown architecture/i,
    facts: log => ({ architecture: /architecture:?\s*'([^']+)'/i.exec(log)?.[1] }),
    reason: ({ architecture }) => {
      const which = architecture ? `this model (${architecture})` : 'this model';
      return `This engine is too old for ${which}. Update OGAI-E, or pick another model.`;
    }
  },
  {
    code: 'os_too_old',
    when: /newer than the running os|built for (?:mac\s?os|ios).*newer|dyld.*newer/i,
    reason: () => 'The engine needs a newer version of the operating system than this machine runs.'
  },
  {
    code: 'out_of_memory',
    when: [RAN_OUT, /bad_alloc|insufficient memory|cannot allocate|unable to allocate|\boom\b/i],
    reason: () => 'This model needs more memory than this machine has free. Try a smaller one.'
  },
  {
    code: 'gpu_unsupported',
    when: /errorextensionnotpresent|loader_validate_device_extensions|failed to validate extensions in list/i,
    facts: log => ({ extension: /device extension\s+(VK_\w+)/i.exec(log)?.[1] }),
    reason: ({ extension }) => {
      const what = extension ? `${extension}, which the GPU engine needs` : 'a feature the GPU engine needs';
      return `This graphics driver is missing ${what}. Update the driver, or run on the CPU.`;
    }
  },
  {
    code: 'speculation_unsupported',
    when: /doesn'?t contain mtp layers|failed to create mtp context|target and draft vocabs are not compatible|draft model vocab type must match target model/i,
    reason: () => 'This model does not support the speculative decoding it was asked to use.'
  },
  {
    code: 'missing_library',
    when: /0xc0000135|status_dll_not_found|library not loaded|image not found|dyld: .*not found|no such file.*\.dylib|error while loading shared libraries|symbol not found/i,
    reason: () => 'A library the engine needs is missing. Install OGAI-E again.'
  },
  {
    code: 'gpu_fault',
    when: /compute error|cuda error|device lost|ErrorDeviceLost|vk::DeviceLostError/i,
    reason: () => 'The GPU stopped responding while the model loaded.'
  },
  {
    // A download cut short, an error page saved as a model, or bytes that are no model. Above model_unsupported: a file
    // cut short can also miss its last tensors. A healthy log says "truncated = 0" after every answer.
    code: 'model_corrupt',
    when: [
      /(?:bad|invalid|failed to read) magic|not a gguf|failed to read (?:header|key-value|tensor)/i,
      /exceeds remaining file size|\btruncated\b(?! =)|corrupt|incomplete download|within (?:the )?file bounds|tensor[^\n]*invalid data/i
    ],
    reason: () => 'The model file is damaged or incomplete. Download it again.'
  },
  {
    // A whole file, of a kind or from a version this engine cannot run.
    // An unregistered tensor type has block size 0; one past the known range is an "invalid ggml type".
    code: 'model_unsupported',
    when: [
      /invalid ggml type|unknown ggml type|unsupported tensor type|not a multiple of block size \(0\)|unsupported (?:arch|gguf|file)|unknown (?:pre-)?tokenizer/i,
      /missing tensor|tensor[^\n]*not found|wrong (?:shape|size|type|array length|number of tensors)|key not found in model|(?:bad|this) gguf (?:file )?version/i
    ],
    reason: () => 'This model was made for a different engine. Pick another version of it.'
  },
  {
    code: 'port_in_use',
    when: /eaddrinuse|address already in use|failed to (?:bind|listen).*port/i,
    facts: log => ({ port: portIn(log) }),
    reason: ({ port }) => {
      const which = port ? `port ${port}` : 'the port this model needs';
      return `Another program is using ${which}. Close it, then load the model again.`;
    }
  },
  {
    code: 'model_missing',
    when: /failed to open (?:gguf )?file|no such file or directory/i,
    reason: () => 'The model file is not where it was. Download it again.'
  },
  {
    code: 'engine_start_failed',
    when: /failed to (?:create|initiali[sz]e) (?:the )?(?:\S+ )?(?:context|memory|backend|device|graph)/i,
    reason: () => 'The engine could not start with this model. Load it again, or pick a smaller one.'
  },
  {
    code: 'model_load_unexplained',
    when: /failed to load (?:the )?model|model loading error/i,
    reason: () => 'The model did not load, and the engine did not say why. Load it again, or pick another model.'
  }
];

/** A setting the engine service would not pass on. Its own words say which one, and nothing is wrong with the model. */
const REFUSED_SETTING = 'invalid custom ';

const refusesSetting = (engineLog: string): boolean =>
  engineLog
    .toLowerCase()
    .split('\n')
    .some(line => {
      const at = line.indexOf(REFUSED_SETTING);
      return at >= 0 && line.includes(' arguments', at + REFUSED_SETTING.length);
    });

/** What stopped a model from loading, or undefined when the engine's output names no cause we know. */
export function loadFailure(engineLog: string): LoadFailure | undefined {
  if (refusesSetting(engineLog)) return undefined;
  const cause = CAUSES.find(({ when }) => [when].flat().some(words => words.test(engineLog)));
  if (!cause) return undefined;
  const named = Object.entries(cause.facts?.(engineLog) ?? {}).filter(([, value]) => value !== undefined);
  const facts: LoadFailureFacts = Object.fromEntries(named);
  return { code: cause.code, facts, reason: cause.reason(facts) };
}

/** Whether an engine's refusal to answer means the graphics chip let go of a loaded model. Running out of memory in
 *  the middle of an answer counts too: the model is no use until it is loaded again. Only for the message of a failed
 *  request: a healthy log names the chip's library on every start. */
export const gpuStopped = (message: string): boolean =>
  RAN_OUT.test(message) ||
  /compute error|cuda error|ggml_cuda|device lost|ErrorDeviceLost|DeviceLostError|cudaMalloc/i.test(message);

/** Why a loaded model refused or dropped one request. Nothing is wrong with the model, and it stays loaded. */
export type RequestFailureCode =
  /** The request is longer than the model's context. */
  | 'too_long'
  /** A tool's schema could not be turned into rules for the answer. */
  | 'tool_schema'
  /** The request could not be read: broken text, or pictures that do not match the prompt. */
  | 'unreadable'
  /** The graphics chip stopped while it answered. */
  | 'gpu_fault';

/** How each engine says that a chat does not fit its context. */
const TOO_LONG = [
  // llama.cpp, in the app and as a server
  /context is full|not enough context space|exceeds? (?:the )?(?:available )?context/i,
  // OpenAI and vLLM, LM Studio
  /context (?:window|length|size) exceeded|maximum context length|context length of only/i,
  // LiteRT-LM, on any chip and then on the Tensor NPU
  /not enough space left in the context window|exceeds available state entries|context window out of bounds/i,
  /exceeding the maximum number of tokens|reached maximum number of tokens|exceeds max sequence length/i
];

/** Whether an engine or a server refused a chat for being longer than its context. */
export const saysTooLong = (message: string): boolean => TOO_LONG.some(words => words.test(message));

/** The context a server named, in tokens, when it refused a chat for being too long. */
export function statedContextLimit(message: string): number | undefined {
  const named = /(?:maximum context length (?:is|of)|available context size \(|context length of only)\s*(\d+)/i.exec(
    message
  )?.[1];
  return Number(named) || undefined;
}

/** What an engine's error says about the request it was answering, or undefined when it names no cause we know. Sent
 *  again as it is, a request refused for any of these but `gpu_fault` is refused again. */
export function requestFailure(message: string): RequestFailureCode | undefined {
  if (saysTooLong(message)) return 'too_long';
  if (/failed to (?:parse|initialize|compile) (?:grammar|json ?schema)/i.test(message)) return 'tool_schema';
  if (/json\.exception|parse error|failed to tokenize/i.test(message)) return 'unreadable';
  return gpuStopped(message) ? 'gpu_fault' : undefined;
}
