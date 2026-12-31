/**
 * What was said, without the marks a speech model writes for silence and noise ([BLANK_AUDIO], (music), *applause*) and
 * without a sentence it looped on. Nothing but marks comes back as ''. Letters of every script count as speech.
 */
export function cleanTranscript(raw: string): string {
  const words = raw
    .replace(/\[[^[\]]*\]/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\*[^*\n]{1,40}\*/g, ' ')
    .replace(/([^.!?\n]{3,300}[.!?])(?:\s+\1)+/g, '$1')
    .split(/\r?\n/)
    .map(line => line.replace(/[^\S\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return /[\p{L}\p{N}]/u.test(words) ? words : '';
}

/** The most a voice model reads well in one go. */
const PASS_CHARS = 300;
/** What a listener waits for is the first pass, so a long opening sentence starts with its first clauses. */
const FIRST_PASS_CHARS = 100;
const SENTENCE_END = /(?<=[.!?…]["'”’)\]]{0,3})\s+|\n+/u;
const CLAUSE_END = /(?<=[,;:—–])\s+/u;

function pack(pieces: string[], max: number): string[] {
  const runs: string[] = [];
  for (const piece of pieces) {
    const last = runs.at(-1);
    if (last !== undefined && last.length + 1 + piece.length <= max) runs[runs.length - 1] = `${last} ${piece}`;
    else runs.push(piece);
  }
  return runs;
}

function split(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const clauses = sentence.split(CLAUSE_END);
  return pack(
    clauses.flatMap(clause => (clause.length <= max ? [clause] : pack(clause.split(/\s+/), max))),
    max
  );
}

/**
 * A text as the passes a voice reads it in, losing nothing. The first is short, so speech starts early. Each later one
 * is at most twice the one before it, so it is made while that one plays.
 */
export function speechPasses(text: string): string[] {
  const sentences = text
    .split(SENTENCE_END)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  if (!sentences.length) return [];
  const [first, ...opening] = split(sentences[0], FIRST_PASS_CHARS);
  const rest = [opening.join(' '), ...sentences.slice(1)].filter(Boolean).flatMap(piece => split(piece, PASS_CHARS));
  const passes = [first];
  for (const piece of rest) {
    const last = passes[passes.length - 1];
    const limit = Math.min(PASS_CHARS, 2 * (passes[passes.length - 2]?.length ?? 0));
    if (last.length + 1 + piece.length <= limit) passes[passes.length - 1] = `${last} ${piece}`;
    else passes.push(piece);
  }
  return passes;
}
