// OGAI-E pick: "give me the fastest / smartest / smallest / trending model this machine runs", for every type.
// One rule for every app and every kind of model. The engine and chip of each pick come from planRoute, so a pick
// is always something the same machine then runs the same way.
import type { EngineModel, EngineModelFile, EngineType } from './contract';
import { planRoute, type RouteContext, type RouteStep } from './route';

export type PickWant = 'fastest' | 'smartest' | 'smallest' | 'trending';

export interface PickFile extends EngineModelFile {
  /** What this copy takes in beside text. Some engines' copies of a model that sees pictures can't. */
  reads?: readonly ('image' | 'audio')[];
}

export interface PickModel extends EngineModel {
  files: readonly PickFile[];
  /** Billions of parameters. */
  params?: number;
  /** A published benchmark score, higher is better. Compare only scores from the same benchmark. */
  score?: number;
  /** Hugging Face's trending score. */
  trending?: number;
  downloads?: number;
}

export interface PickOptions {
  type: EngineType;
  want: PickWant;
  /** Only models that take this in, e.g. ['image'] for chat models that see photos. */
  reads?: readonly ('image' | 'audio')[];
  /** Billions of parameters, both ends included. A model of unknown size is left out when either is set. */
  minParams?: number;
  maxParams?: number;
}

export interface ModelPick<M extends PickModel = PickModel> {
  model: M;
  /** The copy to download. */
  file: PickFile;
  /** The engine and chip that run it here. */
  step: RouteStep;
}

const inRange = (model: PickModel, { minParams, maxParams }: PickOptions): boolean => {
  if (minParams === undefined && maxParams === undefined) return true;
  if (model.params === undefined) return false;
  return model.params >= (minParams ?? 0) && model.params <= (maxParams ?? Number.POSITIVE_INFINITY);
};

/** A model's copies to choose from. When any copy takes in pictures or sound, one that doesn't never replaces it. */
function copies(model: PickModel, needs: PickOptions['reads']): readonly PickFile[] {
  const most = Math.max(0, ...model.files.map(file => file.reads?.length ?? 0));
  return model.files.filter(
    file => (file.reads?.length ?? 0) === most && (needs ?? []).every(input => file.reads?.includes(input))
  );
}

/** Sort keys, smallest first. What a model has no number for goes last. */
function keys(pick: ModelPick, want: PickWant): number[] {
  const { model, file, step } = pick;
  const last = Number.POSITIVE_INFINITY;
  const most = (value: number | undefined) => (value === undefined ? last : -value);
  switch (want) {
    case 'fastest':
      return [step.expected_ms ?? last, file.bytes];
    case 'smartest':
      return [most(model.score), file.bytes];
    case 'smallest':
      return [file.bytes, most(model.score)];
    case 'trending':
      return [most(model.trending), most(model.downloads)];
  }
}

/** The models this machine runs, best first for what was asked, each with the copy to get and what runs it. */
export function pickModels<M extends PickModel>(
  models: readonly M[],
  options: PickOptions,
  machine: Omit<RouteContext, 'model'>
): ModelPick<M>[] {
  const picks: ModelPick<M>[] = [];
  for (const model of models) {
    if (!inRange(model, options)) continue;
    const files = copies(model, options.reads);
    const [step] = planRoute(
      { type: options.type, model: model.id, input: {} },
      { ...machine, model: { ...model, files } }
    ).steps;
    const file = step && files.find(copy => copy.format === step.format && copy.bytes === step.bytes);
    if (file) picks.push({ model, file, step });
  }
  return picks
    .map(pick => ({ pick, order: keys(pick, options.want) }))
    .sort((a, b) => {
      const i = a.order.findIndex((key, at) => key !== b.order[at]);
      return i < 0 ? 0 : a.order[i] < b.order[i] ? -1 : 1;
    })
    .map(({ pick }) => pick);
}
