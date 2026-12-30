// What differs between a picture and a clip. The way through the chips (run.ts) and the job on the engine (job.ts) are
// the same for both.
import type { EngineRanOn, MediaProgress, Read } from '@ogai/router';
import type { ModelFiles } from './setup.js';

/** Settings kept with a model, by Lemonade's names. */
export type Saved = (name: string) => number | undefined;

/** A job as stable-diffusion.cpp's server describes it. */
export interface Job {
  status: string;
  progress?: { stage?: string; completed?: number | null; total?: number | null; pass?: number };
  preview?: { step: number; total_steps: number; b64_json: string } | null;
  result?: { images?: { b64_json?: string }[]; b64_json?: string; mime_type?: string } | null;
  error?: { code?: string; message?: string } | string | null;
}

export interface MediaKind<Plan extends { seed?: number }, Made> {
  type: 'image' | 'video';
  /** What it is called in a sentence. */
  noun: string;
  plan(input: Record<string, unknown>, files: ModelFiles, saved: Saved): Read<Plan>;
  /** Why this computer has no room for it, whichever chip makes it. */
  tooBig?(files: ModelFiles): string | undefined;
  /** The engine's flags, by name. `saving` moves the model's parts to the graphics card as they are needed. */
  flags(files: ModelFiles, plan: Plan, saving: boolean, device: string): Map<string, string>;
  /** Whether to save the card's memory, in the order to try. */
  savings(files: ModelFiles, plan: Plan, device: string, asked: boolean, keptWhole: boolean): Promise<boolean[]>;
  /** The engine's route for it. */
  route: string;
  body(plan: Plan, seed: number, previews: boolean): Record<string, unknown>;
  /** How far a drawing job is, over all its passes. */
  step(plan: Plan, progress: NonNullable<Job['progress']>): { step: number; total?: number };
  made(job: Job, seed: number): Made | undefined;
  /** Whether it came out as nothing. */
  blank(made: Made): boolean;
  reply(model: string, plan: Plan, made: Made, ran_on: EngineRanOn, origin: string): Reply;
}

export type Reply = { ran_on: EngineRanOn } & Record<string, unknown>;
export type Tell = (progress: MediaProgress) => void;
