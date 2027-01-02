import { NativeModules } from 'react-native';
import { EngineStepError, type EngineRanOn, type LabelItem } from '@ogai/router';
import type { EngineModel, Loader, Stopper } from './engine';
import { OgaiError } from './errors';
import { executorch } from './executorch';
import type { Kind, Timings } from './kinds';
import { measured, type Timed } from './measure';
import { ranOn } from './ranOn';

/** Labels: a small model looks at a picture and says how likely each of its labels is. */

export interface LabelResult {
  type: 'label';
  model: string;
  /** Every label the model has, the likeliest first. The scores, 0 to 1, add up to 1. */
  items: LabelItem[];
  timings: Timings;
  ran_on: EngineRanOn;
}

/** The slice of react-native-executorch this file uses. */
interface Pixels {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly format: 'rgb';
  readonly layout: 'hwc';
}
interface Classifier {
  classify(picture: Pixels): Promise<{ readonly label: number; readonly confidence: number }[]>;
  dispose(): void;
}
type Side = { readonly kind: string; readonly value?: number };
interface Opened {
  readonly schema: Readonly<
    Record<string, { readonly inputs: readonly { readonly kind: string; readonly shape?: readonly Side[] }[] }>
  >;
  dispose(): void;
}
export interface Pictures {
  loadModel: (path: string, options?: { eagerLoadMethods?: boolean }) => Opened;
  /** Runs a job of the library's own off the thread the app draws on. */
  wrapAsync<Args extends unknown[], Result>(job: (...args: Args) => Result): (...args: Args) => Promise<Result>;
  createClassifier(model: {
    modelPath: string;
    modelOpts: {
      labels: readonly number[];
      resizeMode: 'stretch';
      interpolation: 'linear';
      normalizeOpts: { alpha: number | readonly number[]; beta: number | readonly number[] };
    };
  }): Promise<Classifier>;
}
/** This package's own reader: a picture file as red, green and blue bytes in base64, at the size asked for. */
interface PictureReader {
  read(path: string, width: number, height: number): Promise<string>;
}

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const pathOf = (path: string): string => path.replace(/^file:\/\//, '');

function reader(): PictureReader {
  const native = NativeModules.OgaiPicture as PictureReader | undefined;
  if (native) return native;
  throw new OgaiError('The picture reader is not in this app yet. Rebuild the app.', 501);
}

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), letter => letter.charCodeAt(0));

/** The size of the pictures a model takes: the last two sides of its input. */
async function sizeFor(engine: Pictures, path: string): Promise<{ width: number; height: number }> {
  const opened = await engine.wrapAsync(engine.loadModel)(path, { eagerLoadMethods: false });
  try {
    const [height, width] = (opened.schema.forward?.inputs[0]?.shape ?? []).slice(-2).map(side => side.value);
    if (!height || !width) throw new Error('it does not take a picture of one size.');
    return { width, height };
  } finally {
    opened.dispose();
  }
}

class PictureLabeller implements EngineModel {
  readonly device = 'cpu';
  broken = false;
  constructor(
    private readonly classifier: Classifier,
    private readonly labels: readonly string[],
    private readonly sides: { width: number; height: number }
  ) {}

  about() {
    return { engine_devices: ['CPU'], tools: false };
  }

  label(picture: string): Promise<Timed<LabelItem[]>> {
    return measured(false, async () => {
      const { width, height } = this.sides;
      const answer = await this.look(pathOf(picture), width, height).catch((error: unknown) => {
        throw new EngineStepError(`The model could not read this picture: ${say(error)}`);
      });
      const scores = new Map(answer.map(({ label, confidence }) => [label, confidence]));
      return this.labels
        .map((label, index) => {
          const score = scores.get(index);
          // An answer with a hole in it is no answer: whoever asked may be deciding what is safe.
          if (score === undefined || !Number.isFinite(score))
            throw new EngineStepError(`The model gave no score for ${label}.`);
          return { label, score, index };
        })
        .sort((a, b) => b.score - a.score);
    });
  }

  private async look(path: string, width: number, height: number) {
    const data = bytesOf(await reader().read(path, width, height));
    return this.classifier.classify({ data, width, height, format: 'rgb', layout: 'hwc' });
  }

  release(): Promise<void> {
    this.classifier.dispose();
    return Promise.resolve();
  }
}

const loadLabeller: Loader = async ({ model, settings }) => {
  const { labels, pixels } = settings;
  if (!labels?.length) throw new OgaiError('Say what the model’s outputs mean, in order, in load.labels.', 400);
  const engine = executorch<Pictures>();
  reader();
  const path = pathOf(model.path);
  try {
    const size = await sizeFor(engine, path);
    const classifier = await engine.createClassifier({
      modelPath: path,
      modelOpts: {
        // By their place, so two outputs with one name stay two.
        labels: labels.map((_, index) => index),
        resizeMode: 'stretch',
        interpolation: 'linear',
        // (pixel / 255 - mean) / std, as one multiplication and one addition.
        normalizeOpts: pixels
          ? { alpha: pixels.std.map(std => 1 / (255 * std)), beta: pixels.mean.map((mean, i) => -mean / pixels.std[i]) }
          : { alpha: 1 / 255, beta: 0 }
      }
    });
    return { engine: new PictureLabeller(classifier, labels, size) };
  } catch (error) {
    throw new EngineStepError(`The model did not load: ${say(error)}`);
  }
};

const stopIf = (stopper: Stopper): void => {
  if (stopper.requested) throw new OgaiError('Stopped.', 499, [], 'stopped');
};

const labelJob: Kind['job'] = ({ input }, _options, stopper) => {
  const { image } = input;
  if (typeof image !== 'string' || !(image.startsWith('/') || image.startsWith('file://')))
    throw new OgaiError('Send the picture’s path on the phone in "image".', 400);
  // It would be left out of the answer without a word.
  if (['text', 'question', 'labels', 'audio'].some(part => input[part] !== undefined))
    throw new OgaiError('On a phone, label reads a picture only. Send nothing but "image".', 400);
  return async loaded => {
    stopIf(stopper);
    if (!loaded.engine.label) throw new OgaiError("This model's engine can't label.", 501);
    const { value, ms, processorShare } = await loaded.engine.label(image);
    stopIf(stopper);
    return {
      type: 'label',
      model: loaded.model.id,
      items: value,
      timings: { ms },
      ran_on: ranOn(loaded, processorShare)
    };
  };
};

export const labelKind: Kind = { loaders: { executorch: loadLabeller }, job: labelJob };
