// Whisper takes one recording at a time. When a second one comes in meanwhile, it goes to a second copy of the model.
import { ask, type LemonadeHost } from '../lemonade-run.js';

const SECOND = '~2';
const RECIPE = 'whispercpp';

export const isCopy = (name: string): boolean => name.endsWith(SECOND);
export const copyOf = (name: string): string => name + SECOND;

interface CopiedModel {
  id: string;
  recipe?: string;
  labels?: string[];
  checkpoint?: string;
  checkpoints?: Record<string, string>;
}

/** Where one recording goes. Call `done` when it is over, however it ended. */
interface Place {
  model: string;
  done: () => void;
}

export class Copies {
  /** Recordings running on each model and on each copy. */
  private readonly running = new Map<string, number>();
  /** Whether a model's copy is in memory, by the copy's name and chip. */
  private readonly ready = new Map<string, Promise<boolean>>();

  constructor(
    private readonly lemonade: () => LemonadeHost,
    /** Lemonade keeps this many speech models in memory. With room for one, a copy would push the first out. */
    private readonly room: number
  ) {}

  /** The copy with the least to do. The second is loaded when it is first needed; if it does not fit, there is one. */
  async place(model: CopiedModel, chip: string): Promise<Place> {
    const second = copyOf(model.id);
    if (model.recipe !== RECIPE || this.room < 2 || this.on(second) >= this.on(model.id)) return this.take(model.id);
    const place = this.take(second);
    if (await this.load(model, chip)) return place;
    place.done();
    return this.take(model.id);
  }

  /** The model was freed, so its copy goes too. */
  async free(model?: string): Promise<void> {
    if (model === undefined) return this.ready.clear();
    const second = copyOf(model);
    const loaded = [...this.ready.keys()].filter(key => key.startsWith(`${second} `));
    for (const key of loaded) this.ready.delete(key);
    if (loaded.length) await this.post('unload', { model_name: second });
  }

  private on(name: string): number {
    return this.running.get(name) ?? 0;
  }

  private take(name: string): Place {
    this.running.set(name, this.on(name) + 1);
    return { model: name, done: () => this.running.set(name, this.on(name) - 1) };
  }

  private load(model: CopiedModel, chip: string): Promise<boolean> {
    const name = copyOf(model.id);
    const key = `${name} ${chip}`;
    const loading = this.ready.get(key) ?? this.list(model, name, chip);
    this.ready.set(key, loading);
    return loading;
  }

  private async list(model: CopiedModel, name: string, chip: string): Promise<boolean> {
    const files = model.checkpoints ? { checkpoints: model.checkpoints } : { checkpoint: model.checkpoint };
    return (
      (await this.post('pull', { model_name: `user.${name}`, recipe: RECIPE, labels: ['transcription'], ...files })) &&
      (await this.post('load', { model_name: name, [`${RECIPE}_backend`]: chip }))
    );
  }

  private async post(path: string, body: Record<string, unknown>): Promise<boolean> {
    const reply = await ask(this.lemonade(), `/api/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => undefined);
    await reply?.arrayBuffer().catch(() => undefined);
    return reply?.ok ?? false;
  }
}
