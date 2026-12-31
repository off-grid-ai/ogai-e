// Why a model did not load, read from what its engine wrote. llama-server says only "failed to start" to its host;
// the cause is in its log. Pure, so any host (the ogai-e server, a phone app) can use it on its engine's output.

export type LoadFailureCode =
  | 'engine_outdated'
  | 'os_too_old'
  | 'out_of_memory'
  | 'gpu_unsupported'
  | 'gpu_fault'
  | 'speculation_unsupported'
  | 'missing_library'
  | 'model_unsupported'
  | 'model_missing'
  | 'model_corrupt';

export interface LoadFailure {
  /** Stable, for code to branch on. */
  code: LoadFailureCode;
  /** One or two plain sentences: what is wrong, and what to do about it. */
  reason: string;
}

/** The engine's own words, matched most specific first: nearly every failure also ends in "failed to load model". */
const CAUSES: readonly { code: LoadFailureCode; when: RegExp; reason: (log: string) => string }[] = [
  {
    code: 'engine_outdated',
    when: /unknown model architecture|unsupported model architecture|unknown architecture/i,
    reason: log => {
      const name = /architecture:?\s*'([^']+)'/i.exec(log)?.[1];
      const which = name ? `this model (${name})` : 'this model';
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
    when: /failed to allocate|out of memory|insufficient memory|cannot allocate|unable to allocate|vk_error_out_of_device_memory|\boom\b/i,
    reason: () => 'This model needs more memory than this machine has free. Try a smaller one.'
  },
  {
    // Above model_corrupt on purpose: the same log carries the generic "failed to load model" line.
    code: 'gpu_unsupported',
    when: /errorextensionnotpresent|loader_validate_device_extensions|failed to validate extensions in list/i,
    reason: log => {
      const missing = /device extension\s+(VK_\w+)/i.exec(log)?.[1];
      const what = missing ? `${missing}, which the GPU engine needs` : 'a feature the GPU engine needs';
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
    when: /0xc0000135|status_dll_not_found|library not loaded|image not found|dyld: .*not found|error while loading shared libraries|symbol not found/i,
    reason: () => 'A library the engine needs is missing. Install OGAI-E again.'
  },
  {
    code: 'gpu_fault',
    when: /compute error|cuda error|device lost|ErrorDeviceLost|vk::DeviceLostError/i,
    reason: () => 'The GPU stopped responding while the model loaded.'
  },
  {
    // An unregistered tensor type has block size 0; one past the known range is an "invalid ggml type".
    code: 'model_unsupported',
    when: /invalid ggml type|unknown ggml type|unsupported tensor type|not a multiple of block size \(0\)/i,
    reason: () => 'This model was made for a different engine. Pick another version of it.'
  },
  {
    code: 'model_missing',
    when: /failed to open (?:gguf )?file|no such file or directory/i,
    reason: () => 'The model file is not where it was. Download it again.'
  },
  {
    code: 'model_corrupt',
    when: /failed to load model|invalid magic|tensor.*not found|gguf.*(?:invalid|corrupt|truncat)|done_getting_tensors.*wrong/i,
    reason: () => 'The model file is damaged or incomplete. Download it again.'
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
  const cause = CAUSES.find(c => c.when.test(engineLog));
  return cause && { code: cause.code, reason: cause.reason(engineLog) };
}
