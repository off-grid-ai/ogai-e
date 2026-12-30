// A small model that writes a text again, better (grammar correction and the like), asked the way any chat model is.
import type { EngineRanOn } from '@ogai/router';
import { refuse, type OnnxRun } from '../onnx-route.js';

/** Marks a model that writes the last message again, and answers nothing else. */
export const REWRITE_LABEL = 'rewrite';

interface Rewritten {
  text: string;
  finish_reason: string;
  prompt_tokens: number;
  completion_tokens: number;
}

/** What it takes: the last message. The reply is a chat reply, in one piece. */
export function rewriteRun(
  model: string,
  input: Record<string, unknown>,
  stream: boolean
): Pick<OnnxRun<Rewritten>, 'route' | 'body' | 'answer'> {
  if (stream) throw refuse(400, `${model} answers in one piece: leave out "stream".`);
  const text = (Array.isArray(input.messages) ? (input.messages.at(-1) as { content?: unknown }) : undefined)?.content;
  if (typeof text !== 'string' || !text.trim())
    throw refuse(400, `${model} writes a text again: send it as the last message.`);
  return {
    route: '/rewrite',
    body: Buffer.from(JSON.stringify({ text })),
    answer: (said, ranOn: EngineRanOn) => ({
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: said.text }, finish_reason: said.finish_reason }],
      usage: {
        prompt_tokens: said.prompt_tokens,
        completion_tokens: said.completion_tokens,
        total_tokens: said.prompt_tokens + said.completion_tokens
      },
      ran_on: ranOn
    })
  };
}
