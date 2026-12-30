// A chat model that is here twice, as a GGUF for llama.cpp and as an MLX folder, runs on whichever is faster on this
// Mac with the same answers (mlx-choice.ts holds the rules). This finds the pairs and times them, once each, after a
// reply: nobody waits for it. What was found is kept under the names of the files, which stay the same when a model is
// listed under another name or its folder moves.
import fs from 'node:fs';
import path from 'node:path';
import { GGUF_HEADER_BYTES, ggufValues } from '@ogai/router';
import {
  ggufShape,
  MLX_CHECKS,
  MlxChoices,
  mlxLmLacks,
  mlxShape,
  type EngineMeasure,
  type InstalledForms,
  type MlxChoice,
  type ModelShape
} from './mlx-choice.js';

/** MLX on this Mac. */
export interface MlxHere {
  /** The file that keeps what was measured. */
  choices: string;
  /** What was measured here before OGAI-E did it, by the names of the GGUF file and the MLX folder. */
  known?: readonly MlxChoice[];
  /** Whether MLX is set up. Before that no model moves to it on its own. */
  ready: () => boolean;
  /** The folder of the mlx-lm it runs. */
  library: () => string | undefined;
}

interface Listed {
  id: string;
  recipe?: string;
  labels?: string[];
  checkpoint?: string;
  checkpoints?: Record<string, string>;
}

interface TwinHost {
  models: () => Promise<Listed[]>;
  /** The models in memory. */
  loaded: () => Promise<string[]>;
  /** One chat request to the engine that has the model. */
  chat: (body: Record<string, unknown>) => Promise<Response>;
  log: (line: string) => void;
}

/** A realistic turn after the checks: about 200 tokens to read and a reply long enough to fill 200 tokens. */
const TURN_PROMPT = [
  'Here are my notes from this morning. The team met at nine to plan the spring release of the',
  'garden app. Priya said the photo upload still fails on slow connections and wants it retried',
  'three times before the user sees an error. Tom thinks the onboarding has too many screens and',
  'proposed cutting it from five to two, keeping only the plant picker and the reminder time.',
  'Sara reported that support tickets doubled after the last update, mostly about reminders',
  'arriving an hour late after the clocks changed. We agreed to fix the reminder bug first, then',
  'the upload retry, and to test the shorter onboarding with ten users before deciding. Budget is',
  'fixed, the release date is the second week of April, and nobody can take leave in March.',
  'Write a full status update for the wider company from these notes, in plain sentences, covering',
  'every decision, owner and date, and what customers will notice.'
].join(' ');
const TURN_TOKENS = 200;
const CHECK_TOKENS = 64;

const NOT_CHAT = ['embeddings', 'reranking', 'transcription', 'tts', 'speech', 'ocr'];

function header(file: string): Buffer {
  const at = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(GGUF_HEADER_BYTES);
    return bytes.subarray(0, fs.readSync(at, bytes, 0, bytes.length, 0));
  } finally {
    fs.closeSync(at);
  }
}

export class MlxTwins {
  /** Shapes read once per file and its modification time: every chat request asks. */
  private readonly shapes = new Map<string, ModelShape | null>();
  private readonly folders = new Map<string, string>();
  /** Other names a listed model goes by, as whoever listed it said. */
  private readonly names = new Map<string, readonly string[]>();
  private readonly choices: MlxChoices;

  constructor(
    private readonly host: TwinHost,
    mlx: MlxHere
  ) {
    this.choices = new MlxChoices(
      mlx.choices,
      (engine, model) => this.measure(engine, model),
      id => {
        const folder = this.folders.get(id);
        return folder ? mlxLmLacks(folder, mlx.library()) : undefined;
      },
      host.log
    );
    this.choices.adopt(mlx.known ?? []);
  }

  /** A GGUF's file name may say little of which model it is: any of these may be the one its MLX copy shares. */
  alsoCalled(model: string, names: readonly string[]): void {
    this.names.set(model, names);
  }

  /** The pair this model belongs to and what is known of it, from either side. */
  async choice(model: string): Promise<MlxChoice | undefined> {
    const { file, forms, listed } = await this.find(model);
    const found = file && this.choices.choice(file, forms);
    if (!found) return undefined;
    // The model that was asked for stays itself: one file can be listed under several names.
    const idOf = (name: string): string => (name === file ? model : listed.find(one => one.file === name)!.id);
    return { ...found, gguf: idOf(found.gguf), mlx: idOf(found.mlx) };
  }

  /** After a good reply: times the pair in the background, when nothing is known of it yet. */
  async replied(model: string): Promise<void> {
    const { file, forms } = await this.find(model);
    if (file) this.choices.replied(file, forms);
  }

  private async find(model: string) {
    const { listed, ...forms } = await this.forms();
    return { listed, forms, file: listed.find(({ id }) => id === model)?.file };
  }

  /** The chat models that are files here, by the names of those files. */
  private async forms(): Promise<InstalledForms & { listed: { id: string; file: string }[] }> {
    const listed: { id: string; file: string }[] = [];
    const gguf: { id: string; shape: ModelShape | null }[] = [];
    const mlx: typeof gguf = [];
    for (const { id, recipe, labels = [], checkpoint, checkpoints } of await this.host.models()) {
      const main = checkpoints?.main ?? checkpoint ?? '';
      if (!path.isAbsolute(main)) continue;
      const file = path.basename(main);
      if (recipe === 'mlx') {
        this.folders.set(file, main);
        listed.push({ id, file });
        mlx.push({ id: file, shape: this.shape(path.join(main, 'config.json'), () => mlxShape(main)) });
      } else if (recipe === 'llamacpp' && !labels.some(label => NOT_CHAT.includes(label))) {
        const also = this.names.get(id) ?? [];
        listed.push({ id, file });
        gguf.push({
          id: file,
          shape: this.shape(main, () => ggufShape(ggufValues(header(main)), file, id, ...also), also.join('|'))
        });
      }
    }
    return { gguf, mlx, listed };
  }

  private shape(file: string, read: () => ModelShape | null, also = ''): ModelShape | null {
    try {
      const key = `${file}:${fs.statSync(file).mtimeMs}:${also}`;
      if (!this.shapes.has(key)) this.shapes.set(key, read());
      return this.shapes.get(key) ?? null;
    } catch {
      return null;
    }
  }

  /** Runs the checks on one engine. llama.cpp is timed only on a model it has in memory, so nothing loads again. */
  private async measure(engine: 'mlx' | 'llamacpp', file: string): Promise<EngineMeasure> {
    const { listed } = await this.forms();
    const ids = listed.filter(one => one.file === file).map(({ id }) => id);
    const loaded = engine === 'llamacpp' ? await this.host.loaded() : ids;
    const model = ids.find(id => loaded.includes(id));
    if (!model) throw new Error(`${file} is not the loaded chat model.`);
    const right: boolean[] = [];
    for (const { question, answer } of MLX_CHECKS)
      right.push(answer.test((await this.ask(model, question, CHECK_TOKENS)).text));
    const turn = await this.ask(model, TURN_PROMPT, TURN_TOKENS);
    return { right, turnSeconds: turn.seconds, replyTokens: turn.tokens };
  }

  /** One chat, the way both engines take it: no thinking, the same answer every time. */
  private async ask(model: string, question: string, most: number) {
    const started = performance.now();
    const reply = await this.host.chat({
      model,
      messages: [{ role: 'user', content: question }],
      max_tokens: most,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false }
    });
    const body = (await reply.json()) as {
      choices?: { message?: { content?: string; reasoning_content?: string } }[];
      usage?: { completion_tokens?: number };
      error?: { message?: string };
    };
    if (!reply.ok) throw new Error(body.error?.message ?? `HTTP ${reply.status}`);
    const message = body.choices?.[0]?.message;
    return {
      text: `${message?.reasoning_content ?? ''} ${message?.content ?? ''}`,
      tokens: body.usage?.completion_tokens ?? 0,
      seconds: (performance.now() - started) / 1000
    };
  }
}
