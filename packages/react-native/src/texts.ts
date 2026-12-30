import type { LlamaContext } from '@ogai/llama.rn';
import { EngineStepError } from '@ogai/router';
import { OgaiError } from './errors';
import type { Stopper } from './engine';
import type { LlamaModel } from './llama';

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One vector for each text. */
export async function embedOn(loaded: LlamaModel, texts: string[], stopper: Stopper): Promise<number[][]> {
  const vectors: number[][] = [];
  for (const text of texts) {
    if (stopper.requested) throw new OgaiError('Stopped.', 499);
    try {
      vectors.push((await loaded.context.embedding(text)).embedding);
    } catch (error) {
      throw new EngineStepError(message(error));
    }
  }
  return vectors;
}

export interface Ranked {
  index: number;
  relevance_score: number;
}

/** The marks the engine puts around a question and a text. */
const PAIR_MARKS = 8;
/** What the engine scores a text it could not read. */
const NO_SCORE = -1e6;

const ranking = new WeakSet<LlamaContext>();

/** Every text's score against the question, best first. */
export async function rerankOn(loaded: LlamaModel, query: string, documents: string[]): Promise<Ranked[]> {
  const { context } = loaded;
  const length = async (text: string): Promise<number> => (await context.tokenize(text)).tokens.length;
  const { size } = loaded;
  const room = size - (await length(query)) - PAIR_MARKS;
  for (const [index, document] of documents.entries()) {
    if ((await length(document)) > room)
      throw new OgaiError(`Text ${index + 1} is too long for this model. Split it and send the parts.`, 413);
  }
  // The engine's one-off rerank() samples a next word that a reranker does not have, and aborts the app
  // (@ogai/llama.rn b13705.6 and before). Its parallel route reads the score and nothing else.
  if (!ranking.has(context)) {
    await context.parallel.enable({ n_parallel: 1, n_batch: size });
    ranking.add(context);
  }
  const { promise } = await context.parallel.rerank(query, documents);
  const ranked = (await promise).map(({ index, score }) => ({ index, relevance_score: score }));
  if (ranked.some(text => text.relevance_score <= NO_SCORE))
    throw new EngineStepError('The model could not read the texts.');
  return ranked;
}
