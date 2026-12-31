// Labels: a small model looks at something and says what it is, or picks one of the answers it is given. The rules live
// here, so a computer and a phone ask the same model the same way and read its answer the same way.

export interface LabelInput {
  /** The text to look at. */
  text?: string;
  /** What to decide about it. */
  question?: string;
  /** The answers to pick from, 2 to 10. */
  labels?: string[];
  [key: string]: unknown;
}

/** One thing the model said. Which fields it has depends on the model. */
export interface LabelItem {
  label?: string;
  /** How sure the model is, 0 to 1. */
  score?: number;
  /** Where `label` is in the `labels` you sent. */
  index?: number;
  /** When it starts and ends, in seconds, for a model that listens. */
  start?: number;
  end?: number;
}

type Fields = Record<string, unknown>;
type Read<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Each answer goes to the model as one letter, so a long answer is as easy to pick as a short one. */
const LETTERS = 'ABCDEFGHIJ';
/** The engine lists this many of the likeliest tokens. Words can come before the letters. */
const LISTED = 64;

export interface LabelAsk {
  /** What llama-server's completions route is sent. */
  body: Fields;
  /** The items in its answer, the likeliest first. */
  read(answer: Fields): Read<LabelItem[]>;
}

export interface LabelQuestion {
  text: string;
  question: string;
  labels: string[];
}

/** What to decide, checked. `most` is as many answers as the model can pick from. */
export function readLabelQuestion(input: Fields, most = Infinity): Read<LabelQuestion> {
  const { text = '', question, labels } = input;
  if (typeof text !== 'string') return bad('"text" is the text to look at.');
  if (typeof question !== 'string' || !question.trim()) return bad('Say what to decide in "question".');
  if (!Array.isArray(labels) || !labels.every(label => typeof label === 'string' && label.trim()))
    return bad('Send the answers to pick from in "labels".');
  if (labels.length < 2 || labels.length > most)
    return bad('Send 2 ' + (most === Infinity ? 'or more' : `to ${most}`) + ' answers in "labels".');
  // It would be left out of the answer without a word.
  if (input.image !== undefined || input.audio !== undefined)
    return bad('This model picks from text. Leave out "image" and "audio".');
  return { ok: true, value: { text, question, labels: labels as string[] } };
}

/** Each label with its share of the chances, the likeliest first. Undefined when none has any. */
export function labelItems(labels: readonly string[], chances: readonly number[]): LabelItem[] | undefined {
  const total = chances.reduce((sum, chance) => sum + chance, 0);
  if (total <= 0) return undefined;
  return labels
    .map((label, index) => ({ label, score: (chances[index] ?? 0) / total, index }))
    .sort((a, b) => b.score - a.score);
}

/** Ask a text model to pick one of the labels: it writes one letter, and how likely each letter was is the score. */
export function askForLabel(input: Fields): Read<LabelAsk> {
  const asked = readLabelQuestion(input, LETTERS.length);
  if (!asked.ok) return asked;
  const { text, question, labels: names } = asked.value;
  // The words the Decider models were trained on.
  const prompt = [
    `Context:\n${text}`,
    `Question: ${question}`,
    'Options:',
    ...names.map((name, index) => `(${LETTERS[index]}) ${name}`),
    'Answer: ('
  ].join('\n');
  return {
    ok: true,
    value: {
      body: {
        prompt,
        max_tokens: 1,
        logprobs: LISTED,
        post_sampling_probs: true,
        // Every answer keeps its chance, and the scores are as sure as the Decider models are right.
        temperature: 1.3,
        top_k: 0,
        top_p: 1,
        min_p: 0,
        grammar: `root ::= [${LETTERS.slice(0, names.length)}]`
      },
      read: answer => readPicked(answer, names)
    }
  };
}

/** The engine only narrows its list to the letters when its first choice was not one of them, so the list can also hold
 *  words, and the same letter after a space. Only the letter itself is an answer. */
interface Listed {
  token?: string;
  prob?: number;
}

function readPicked(answer: Fields, labels: readonly string[]): Read<LabelItem[]> {
  const choices = answer.choices as { logprobs?: { content?: (Listed & { top_probs?: Listed[] })[] } }[] | undefined;
  const written = choices?.[0]?.logprobs?.content?.[0];
  const chances = labels.map(() => 0);
  for (const { token = '', prob = 0 } of written ? [written, ...(written.top_probs ?? [])] : []) {
    const index = token.length === 1 ? LETTERS.indexOf(token) : -1;
    if (index >= 0 && index < labels.length) chances[index] = prob;
  }
  const items = labelItems(labels, chances);
  return items ? { ok: true, value: items } : bad('The model did not pick any of the labels.');
}
