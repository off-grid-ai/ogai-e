import { NativeModules } from 'react-native';
import type { Loader, Stopper } from '../engine';
import { OgaiError } from '../errors';
import { measured, type Timed } from '../measure';
import { fromPcm16 } from './sound';
import {
  finished,
  say,
  SpeechModel,
  stopped,
  untilStopped,
  type Heard,
  type Listening,
  type Speaking,
  type Voice
} from './types';
import { cleanTranscript, speechPasses } from './words';

/**
 * The phone's own voice and speech recognition, Android's and Apple's. Nothing to download, and nothing leaves the
 * phone: native offers offline voices and on-device recognition only.
 */
interface NativeSpeech {
  voices(): Promise<Voice[]>;
  /** One text as 16-bit samples in base64. */
  synthesize(text: string, voice: string | null, speed: number): Promise<{ audio: string; sampleRate: number }>;
  /** Drop what is being made. Its promise settles. */
  stop(): void;
  canRecognize(): Promise<boolean>;
  transcribe(path: string, language: string): Promise<string>;
}

const native = (): NativeSpeech | undefined => NativeModules.OgaiSpeech as NativeSpeech | undefined;

function required(): NativeSpeech {
  const module = native();
  if (module) return module;
  throw new OgaiError(
    "This app was built without the phone's own speech. Rebuild it after installing the package.",
    501
  );
}

/** What the phone can do by itself. */
export const phoneSpeech = {
  /** Whether this app was built with the native part. */
  isHere: (): boolean => !!native(),
  /** The voices on this phone. Read them again when the person may have added one in the phone's settings. */
  voices: async (): Promise<Voice[]> => (await native()?.voices()) ?? [],
  /** Whether it can turn a recording into text without a server. */
  canTranscribe: async (): Promise<boolean> => (await native()?.canRecognize()) ?? false
};

/** Native says why in a code: 'language-not-installed', 'language-not-supported', 'not-allowed'… */
const refused = (error: unknown): OgaiError =>
  new OgaiError(say(error), 503, [], (error as { code?: string }).code?.replace(/-/g, '_') ?? 'engine_failed');

/** The phone does not work out the language by itself, so with none given it is the phone's own. */
function phoneLanguage(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return 'en';
  }
}

class PhoneSpeech extends SpeechModel {
  readonly device = 'cpu';
  constructor(private readonly speech: NativeSpeech) {
    super();
  }

  async transcribe(job: Listening, stopper: Stopper): Promise<Timed<Heard>> {
    const path = await finished(job, stopper);
    const language = job.language && job.language !== 'auto' ? job.language : phoneLanguage();
    return measured(false, async () => {
      try {
        const text = await untilStopped(this.speech.transcribe(path, language), stopper);
        return { text: cleanTranscript(text), language, segments: [] };
      } catch (error) {
        throw error instanceof OgaiError ? error : refused(error);
      }
    });
  }

  speak({ text, voice, speed, onAudio }: Speaking, stopper: Stopper): Promise<Timed<void>> {
    return measured(false, async () => {
      for (const pass of speechPasses(text)) {
        if (stopper.requested) throw stopped();
        try {
          const making = this.speech.synthesize(pass, voice ?? null, speed);
          const { audio, sampleRate } = await untilStopped(making, stopper, () => this.speech.stop());
          onAudio({ samples: fromPcm16(audio), sampleRate });
        } catch (error) {
          throw error instanceof OgaiError ? error : refused(error);
        }
      }
    });
  }

  /** It lives in the phone's own process. */
  async release(): Promise<void> {}
}

export const loadPhoneSpeech: Loader = async ({ role }) => {
  const speech = required();
  if (role === 'stt' && !(await speech.canRecognize()))
    throw new OgaiError('This phone cannot recognize speech by itself. Use a Whisper model.', 501, [], 'unavailable');
  if (role === 'tts' && !(await speech.voices()).length)
    throw new OgaiError(
      "This phone has no voice installed. Add one in the phone's text-to-speech settings.",
      501,
      [],
      'unavailable'
    );
  return { engine: new PhoneSpeech(speech) };
};
