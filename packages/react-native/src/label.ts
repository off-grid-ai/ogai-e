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
interface Classifier {
  forward(picture: string): Promise<Record<string, unknown>>;
  delete(): void;
}
interface Pictures {
  ClassificationModule: {
    fromCustomModel(
      model: string,
      config: { labelMap: Record<string, number>; preprocessorConfig?: { normMean: number[]; normStd: number[] } }
    ): Promise<Classifier>;
  };
}

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const asUrl = (path: string): string => (path.startsWith('file://') ? path : `file://${path}`);

class PictureLabeller implements EngineModel {
  readonly device = 'cpu';
  broken = false;
  constructor(
    private readonly classifier: Classifier,
    private readonly labels: readonly string[]
  ) {}

  about() {
    return { engine_devices: ['CPU'], tools: false };
  }

  label(picture: string): Promise<Timed<LabelItem[]>> {
    return measured(false, async () => {
      const scores = await this.classifier.forward(asUrl(picture)).catch((error: unknown) => {
        throw new EngineStepError(`The model could not read this picture: ${say(error)}`);
      });
      return this.labels
        .map((label, index) => {
          const score = scores[label];
          // An answer with a hole in it is no answer: whoever asked may be deciding what is safe.
          if (typeof score !== 'number' || !Number.isFinite(score))
            throw new EngineStepError(`The model gave no score for ${label}.`);
          return { label, score, index };
        })
        .sort((a, b) => b.score - a.score);
    });
  }

  release(): Promise<void> {
    this.classifier.delete();
    return Promise.resolve();
  }
}

const loadLabeller: Loader = async ({ model, settings }) => {
  const { labels, pixels } = settings;
  if (!labels?.length) throw new OgaiError('Say what the model’s outputs mean, in order, in load.labels.', 400);
  const { engine } = executorch<Pictures>();
  try {
    const classifier = await engine.ClassificationModule.fromCustomModel(asUrl(model.path), {
      labelMap: Object.fromEntries(labels.map((label, index) => [label, index])),
      ...(pixels ? { preprocessorConfig: { normMean: pixels.mean, normStd: pixels.std } } : {})
    });
    return { engine: new PictureLabeller(classifier, labels) };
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
