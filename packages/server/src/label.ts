// A request for a label, as the engine takes it, and the engine's answer, as the caller gets it.
import { askForLabel, type LabelAsk } from '@ogai/router';
import type { LemonadeBody } from './lemonade-run.js';

/** Text is why it can't take the request, which the gateway answers with 400. */
export function labelBody(model: string, input: Record<string, unknown>): LemonadeBody | string {
  const ask = askForLabel(input);
  return ask.ok ? asSent(model, ask.value) : ask.error;
}

function asSent(model: string, ask: LabelAsk): LemonadeBody {
  return {
    body: JSON.stringify({ model, ...ask.body }),
    contentType: 'application/json',
    read: answer => {
      const items = ask.read(answer);
      return items.ok
        ? { answer: { model, items: items.value } }
        : { refused: { status: 502, message: items.error, type: 'no_label' } };
    }
  };
}
