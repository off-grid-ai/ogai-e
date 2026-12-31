import { initLlama, type ContextParams, type LlamaContext } from '@ogai/llama.rn';
import { EngineStepError, type EngineDevice } from '@ogai/router';
import type { Ask, Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { measured, type Timed } from '../measure';
import { finished, say, SpeechModel, stopped, untilStopped, type Heard, type Listening, type Speaking } from './types';
import { cleanTranscript, speechPasses } from './words';

/** Qwen3-ASR (speech to text) and OuteTTS (a voice), both on llama.cpp: a GGUF and a second file that hears or speaks. */

/** The slice of llama.rn's voice calls this package uses. */
type VoiceContext = LlamaContext & {
  initVocoder(options: { path: string; n_batch: number; use_gpu: boolean }): Promise<boolean>;
  isVocoderEnabled(): Promise<boolean>;
  releaseVocoder(): Promise<void>;
  getTTSCapabilities(): Promise<{ builtinVoices: { name: string; isDefault?: boolean }[] }>;
  getFormattedAudioCompletion(options: { prompt: string; speaker?: string }): Promise<{ completionParams: object }>;
  decodeAudioTokens(tokens: number[]): Promise<number[] | Float32Array>;
};

/** Room for a few minutes of sound (about 13 tokens a second) and its words. */
const ASR_CONTEXT = 4096;
const ASR_MOST_WORDS = 1024;
const ASR_TEXT = '<asr_text>';
const VOICE_CONTEXT = 8192;
const VOICE_BATCH = 4096;
const VOICE_THREADS = 4;
const VOICE_SAMPLE_RATE = 24_000;

/** The names Qwen3-ASR writes before its words. */
export const QWEN_ASR_LANGUAGES: Readonly<Record<string, string>> = {
  zh: 'Chinese',
  en: 'English',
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

/** Its reply is `language English<asr_text>the words`. */
function wordsIn(reply: string): string {
  const at = reply.lastIndexOf(ASR_TEXT);
  const words = at >= 0 ? reply.slice(at + ASR_TEXT.length) : reply.replace(/^\s*language\s+\S+\s*/i, '');
  return cleanTranscript(words.replace(/<\|[^|>]*\|>/g, '').replace(/<\/?asr_text>/g, ''));
}

/** llama.rn says stopCompletion() returns a promise; it returns nothing, and may throw. */
const halt = (context: LlamaContext): void =>
  void Promise.resolve()
    .then(() => context.stopCompletion())
    .catch(() => {});

/** Both parts of the model in memory, or neither. */
async function open(
  ask: Ask,
  index: number,
  params: object,
  second: (context: VoiceContext, gpu: boolean) => Promise<boolean>
) {
  const { model, plan } = ask;
  const { device } = plan.steps[index];
  const gpu = device !== 'cpu';
  if (!model.mmprojPath)
    throw new OgaiError(`${model.id} comes in two files. Pass the second one as params.mmproj.`, 400);
  let context: VoiceContext | undefined;
  try {
    context = (await initLlama({
      model: model.path,
      use_mlock: false,
      ...params,
      n_gpu_layers: gpu ? 99 : 0,
      ...(gpu ? {} : { devices: ['CPU'] })
    } as ContextParams)) as VoiceContext;
    if (!(await second(context, gpu))) throw new Error('its second file did not load');
    return { context, device };
  } catch (error) {
    await context?.release().catch(() => {});
    throw new EngineStepError(`This speech model did not load on ${device}: ${say(error)}`);
  }
}

class QwenAsr extends SpeechModel {
  constructor(
    private readonly context: LlamaContext,
    readonly device: EngineDevice
  ) {
    super();
  }

  transcribe(job: Listening, stopper: Stopper): Promise<Timed<Heard>> {
    return finished(job, stopper).then(path => measured(this.device !== 'cpu', () => this.read(path, job, stopper)));
  }

  private async read(url: string, { language }: Listening, stopper: Stopper): Promise<Heard> {
    const { context } = this;
    const messages = [{ role: 'user', content: [{ type: 'input_audio', input_audio: { format: 'wav', url } }] }];
    const named = language ? QWEN_ASR_LANGUAGES[language] : undefined;
    const chat = named ? await context.getFormattedChat(messages, null, { add_generation_prompt: true }) : undefined;
    const reply = context.completion({
      temperature: 0,
      n_predict: ASR_MOST_WORDS,
      // Its reply is started for it with the language, so it writes that one.
      ...(chat ? { prompt: `${chat.prompt}language ${named}${ASR_TEXT}`, media_paths: chat.media_paths } : { messages })
    });
    try {
      const { text } = await untilStopped(reply, stopper, () => halt(context));
      return { text: wordsIn(text ?? ''), ...(named ? { language } : {}), segments: [] };
    } catch (error) {
      await reply.catch(() => {});
      if (error instanceof OgaiError) throw error;
      throw new EngineStepError(`Qwen3-ASR could not transcribe this: ${say(error)}`);
    }
  }

  release(): Promise<void> {
    return this.context.release();
  }
}

export const loadQwenAsr: Loader = async (ask, index) => {
  const { context, device } = await open(ask, index, { n_ctx: ASR_CONTEXT }, (opened, gpu) =>
    opened.initMultimodal({ path: ask.model.mmprojPath!, use_gpu: gpu })
  );
  return { engine: new QwenAsr(context, device) };
};

class OuteTts extends SpeechModel {
  constructor(
    private readonly context: VoiceContext,
    readonly device: EngineDevice,
    private readonly speaker: string | undefined
  ) {
    super();
  }

  speak(job: Speaking, stopper: Stopper): Promise<Timed<void>> {
    return measured(this.device !== 'cpu', async () => {
      for (const pass of speechPasses(job.text)) {
        if (stopper.requested) throw stopped();
        const samples = await this.make(pass, job, stopper);
        if (stopper.requested) throw stopped();
        job.onAudio({ samples, sampleRate: VOICE_SAMPLE_RATE });
      }
    });
  }

  private async make(prompt: string, { voice, onWorking }: Speaking, stopper: Stopper): Promise<Float32Array> {
    const { context } = this;
    const speaker = voice ?? this.speaker;
    const { completionParams } = await context.getFormattedAudioCompletion({
      prompt,
      ...(speaker ? { speaker } : {})
    });
    const making = context.completion({ ...completionParams, speaker } as object, () => onWorking?.());
    try {
      const made = (await untilStopped(making, stopper, () => halt(context))) as { audio_tokens?: number[] };
      return new Float32Array(await context.decodeAudioTokens(made.audio_tokens ?? []));
    } catch (error) {
      await making.catch(() => {});
      if (error instanceof OgaiError) throw error;
      throw new EngineStepError(`The voice stopped: ${say(error)}`);
    }
  }

  async release(): Promise<void> {
    await this.context.releaseVocoder().catch(() => {});
    await this.context.release();
  }
}

export const loadOuteTts: Loader = async (ask, index) => {
  const { context, device } = await open(
    ask,
    index,
    { n_ctx: VOICE_CONTEXT, n_threads: VOICE_THREADS },
    async (opened, gpu) => {
      await opened.initVocoder({ path: ask.model.mmprojPath!, n_batch: VOICE_BATCH, use_gpu: gpu });
      return opened.isVocoderEnabled();
    }
  );
  // The voices come in the second file.
  const { builtinVoices } = await context.getTTSCapabilities();
  const speaker = (builtinVoices.find(voice => voice.isDefault) ?? builtinVoices[0])?.name;
  return { engine: new OuteTts(context, device, speaker) };
};
