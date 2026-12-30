import { EngineStepError, type EngineDevice } from '@ogai/router';
import { NativeModules } from 'react-native';
import type { EngineModel, Loader, Stopper } from './engine';
import { OgaiError } from './errors';
import { loadLlama } from './llama';
import { measured, type Timed } from './measure';
import { inTime } from './time';

/**
 * A search model on a Snapdragon's AI chip, with ONNX Runtime (Android). Its file is prepared for the chip and runs
 * nowhere else. The same model as a .gguf stays beside it on the CPU: it splits the text into tokens, and shows that the
 * chip's answers are right on this phone before one is used.
 */

interface OnnxNative {
  open(path: string, device: 'hexagon', threads: number): Promise<{ id: number; device: string }>;
  embed(id: number, tokens: number[]): Promise<number[]>;
  close(id: number): Promise<void>;
}

/** The longest text a prepared file takes, in tokens (OnnxModule NPU_LENGTH). The rest of a longer one is left out. */
const MAX_TOKENS = 256;
/** What a BERT encoder reads before and after every text. */
const START = 101;
const END = 102;
const LOAD_LIMIT_MS = 30_000;
const CHECK_SENTENCE = 'Your documents stay on your device.';
/** How close the chip's vector must be to the CPU's: its whole-number copy scored 0.93 at worst on real passages. */
const MIN_MATCH = 0.9;

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  const dot = (x: readonly number[], y: readonly number[]): number => x.reduce((sum, v, i) => sum + v * y[i], 0);
  return dot(a, b) / (Math.sqrt(dot(a, a) * dot(b, b)) || 1);
}

class OnnxModel implements EngineModel {
  readonly device: EngineDevice = 'hexagon';
  readonly size = MAX_TOKENS;
  broken = false;
  constructor(
    private readonly native: OnnxNative,
    private readonly id: number,
    /** The same model on the CPU. */
    private readonly twin: EngineModel
  ) {}

  about() {
    return { ...this.twin.about(), engine_devices: ['HTP'] };
  }

  tokenize(text: string): Promise<number[]> {
    return this.twin.tokenize!(text);
  }

  embed(texts: string[], stopper: Stopper): Promise<Timed<number[][]>> {
    return measured(false, async () => {
      const vectors: number[][] = [];
      for (const text of texts) {
        if (stopper.requested) throw new OgaiError('Stopped.', 499, [], 'stopped');
        vectors.push(await this.vectorOf(text));
      }
      return vectors;
    });
  }

  private async vectorOf(text: string): Promise<number[]> {
    const tokens = await this.tokenize(text);
    try {
      return await this.native.embed(this.id, [START, ...tokens.slice(0, MAX_TOKENS - 2), END]);
    } catch (error) {
      this.broken = true;
      throw new EngineStepError(`The AI chip stopped: ${say(error)}`);
    }
  }

  /** Whether the chip gives what the CPU gives. */
  async matches(stopper: Stopper): Promise<boolean> {
    const [mine, right] = await Promise.all([
      this.vectorOf(CHECK_SENTENCE),
      this.twin.embed!([CHECK_SENTENCE], stopper).then(({ value }) => value[0])
    ]);
    return cosine(mine, right) >= MIN_MATCH;
  }

  async release(): Promise<void> {
    await this.native.close(this.id).catch(() => {});
    await this.twin.release();
  }
}

async function open(native: OnnxNative, path: string, threads: number): Promise<number> {
  try {
    const { id, device } = await inTime(native.open(path, 'hexagon', threads), LOAD_LIMIT_MS, late =>
      native.close(late.id)
    );
    if (device === 'hexagon') return id;
    await native.close(id).catch(() => {});
    throw new Error(`it ran on ${device}, not on the AI chip.`);
  } catch (error) {
    throw new EngineStepError(`This search model did not start on the AI chip: ${say(error)}`);
  }
}

export const loadOnnx: Loader = async ask => {
  const { model, settings, plan } = ask;
  const native = NativeModules.OgaiOnnx as OnnxNative | undefined;
  if (!native)
    throw new OgaiError('This app was built without ONNX Runtime. Set ext.ogaiOnnx = true and rebuild it.', 501);
  const { tokenizer } = settings;
  if (!tokenizer)
    throw new OgaiError('A search model for the AI chip needs the same model as a .gguf: set load.tokenizer.', 400);
  const { engine: twin } = await loadLlama(
    {
      ...ask,
      model: { ...model, path: tokenizer.replace(/^file:\/\//, '') },
      plan: { ...plan, steps: [{ ...plan.steps[0], runtime: 'llama.cpp', device: 'cpu' }] }
    },
    0
  );
  let engine: OnnxModel | undefined;
  try {
    engine = new OnnxModel(native, await open(native, model.path, settings.threads ?? 2), twin);
    if (await engine.matches({ requested: false } as Stopper)) return { engine };
    throw new EngineStepError("This phone's AI chip gave wrong results with this search model.");
  } catch (error) {
    await (engine ?? twin).release();
    throw error;
  }
};
