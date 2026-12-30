// Lemonade sorts the keys of every JSON it passes on, and a model reads its tools and its answer's shape in the order
// they are written: another order, another answer. So a llama.cpp chat carries both a second time, as text, which nothing
// sorts. Our build of Lemonade puts them back in that order when it hands the chat to llama.cpp, and takes the text out.
import type { EngineRequest } from '@ogai/router';
import type { LemonadeBody } from './lemonade-run.js';

/** Known to our Lemonade (llamacpp_request.cpp). llama.cpp ignores it, so an older Lemonade may pass it on. */
export const SENT_ORDER = 'ogai_sent_order';

const ORDERED = ['tools', 'response_format'] as const;

/** Whether a caller wrote the field: it is this server's own. */
export const namesSentOrder = ({ input }: EngineRequest): boolean => SENT_ORDER in input;

export function withoutSentOrder(request: EngineRequest): EngineRequest {
  const input = { ...request.input };
  delete input[SENT_ORDER];
  return { ...request, input };
}

/** The chat with its tools and answer format written down as they were sent, when it has either. */
export function withSentOrder(chat: LemonadeBody, { input }: EngineRequest): LemonadeBody {
  const sent = Object.fromEntries(ORDERED.filter(name => input[name] != null).map(name => [name, input[name]]));
  if (!Object.keys(sent).length) return chat;
  // The caller's own bytes stay as they are; the field goes in before the last brace.
  const text = (typeof chat.body === 'string' ? chat.body : Buffer.from(chat.body).toString('utf8')).trimEnd();
  return { ...chat, body: `${text.slice(0, -1)},"${SENT_ORDER}":${JSON.stringify(JSON.stringify(sent))}}` };
}
