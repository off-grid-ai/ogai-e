import { EngineStepError, readEmbedInput, readRerankInput, type EngineRanOn } from '@ogai/router';
import type { ChatAnswer, ChatInput, ChatMessage } from './chat';
import type { Loaded } from './engine';
import { OgaiError } from './errors';
import { engineOf } from './facts';
import type { Kind, Timings } from './kinds';
import { loadLiteRt } from './litert';
import { loadLlama } from './llama';
import { makeItFit } from './memory';
import { loadOnnx } from './onnx';
import { ranOn } from './ranOn';
import type { RunRequest } from './run';
import type { Ranked } from './texts';
import { wholeReply } from './wholeReply';

/** Chat, embeddings and reranking: the kinds that read text. */

export interface ChatResult extends Pick<ChatAnswer, 'text' | 'reasoning' | 'tool_calls' | 'finish_reason' | 'usage'> {
  type: 'chat';
  model: string;
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface EmbedResult {
  type: 'embed';
  model: string;
  embeddings: number[][];
  timings: Timings;
  ran_on: EngineRanOn;
}

export interface RerankResult {
  type: 'rerank';
  model: string;
  /** Each text's place in `documents` and its score, best first. */
  results: Ranked[];
  timings: Timings;
  ran_on: EngineRanOn;
}

const hasPart = (messages: ChatMessage[] | undefined, type: string): boolean =>
  !!messages?.some(m => Array.isArray(m.content) && m.content.some(part => part?.type === type));

const readChatInput = (input: Record<string, unknown>): ChatInput => {
  const chat = input as ChatInput;
  if (Array.isArray(chat.messages) ? chat.messages.length > 0 : typeof chat.prompt === 'string') return chat;
  throw new OgaiError('Send the conversation in "messages", or plain text in "prompt".', 400);
};

function withPictures({ engine, model }: Loaded, request: RunRequest, chat: ChatInput): void {
  for (const [part, can, word] of [
    ['image_url', engine.vision, 'pictures'],
    ['input_audio', engine.audio, 'sound']
  ] as const) {
    if (can || !hasPart(chat.messages, part)) continue;
    if (engineOf(model.path).runtime !== 'llama.cpp')
      throw new OgaiError(
        `${request.model} was loaded without ${word}. Set load.${part === 'image_url' ? 'vision' : 'audio'} if it can read them.`,
        400
      );
    if (!model.mmprojPath)
      throw new OgaiError(
        `${request.model} has no projector for ${word}. Pass params.mmproj, or use a vision model such as lfm2-vl-450m.`,
        400
      );
    throw new EngineStepError(`The projector for ${word} did not load on ${engine.device}.`);
  }
}

const notHere = (type: string): OgaiError => new OgaiError(`This model's engine can't ${type}.`, 501);

const chatJob: Kind['job'] = (request, options, stopper) => {
  const chat = readChatInput(request.input);
  const write: Parameters<typeof wholeReply>[2] = ({ engine }, input, params) => {
    if (!engine.chat) throw notHere('chat');
    return engine.chat(request.session, input, params, options, stopper);
  };
  return async (first, fresh) => {
    withPictures(first, request, chat);
    const { loaded, reply } = await wholeReply(first, fresh, write, chat, request.params ?? {}, options, stopper);
    const { value, ...took } = reply;
    const { prompt_tokens_per_second, tokens_per_second, first_token_ms, ...answer } = value;
    return {
      type: 'chat',
      model: loaded.model.id,
      ...answer,
      timings: {
        ms: took.ms,
        ...(first_token_ms !== undefined ? { first_token_ms } : {}),
        ...(prompt_tokens_per_second ? { prompt_tokens_per_second } : {}),
        ...(tokens_per_second ? { tokens_per_second } : {})
      },
      ran_on: ranOn(loaded, took.processorShare)
    };
  };
};

const embedJob: Kind['job'] = (request, _options, stopper) => {
  const texts = readEmbedInput(request.input);
  if (!texts.ok) throw new OgaiError(texts.error, 400);
  return async loaded => {
    const { engine } = loaded;
    if (!engine.embed) throw notHere('embed');
    const { value, ms, processorShare } = await engine.embed(texts.value, stopper);
    return {
      type: 'embed',
      model: loaded.model.id,
      embeddings: value,
      timings: { ms },
      ran_on: ranOn(loaded, processorShare)
    };
  };
};

const rerankJob: Kind['job'] = request => {
  const asked = readRerankInput(request.input);
  if (!asked.ok) throw new OgaiError(asked.error, 400);
  const { query, documents, topN } = asked.value;
  return async loaded => {
    const { engine } = loaded;
    if (!engine.rerank) throw notHere('rerank');
    const { value, ms, processorShare } = await engine.rerank(query, documents);
    return {
      type: 'rerank',
      model: loaded.model.id,
      results: topN ? value.slice(0, topN) : value,
      timings: { ms },
      ran_on: ranOn(loaded, processorShare)
    };
  };
};

export const chatKind: Kind = {
  loaders: { 'llama.cpp': loadLlama, 'litert-lm': loadLiteRt, mlx: loadLiteRt },
  fits: { 'llama.cpp': makeItFit },
  job: chatJob
};
export const embedKind: Kind = { loaders: { 'llama.cpp': loadLlama, onnxruntime: loadOnnx }, job: embedJob };
export const rerankKind: Kind = { loaders: { 'llama.cpp': loadLlama }, job: rerankJob };
