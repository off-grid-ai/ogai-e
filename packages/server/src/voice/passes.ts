// What a voice reads, cut into parts an engine can read whole, the first one short so the voice starts early.

// Joined emoji are several characters, so each kind is matched on its own.
const PICTOGRAPHS =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u{1F1E6}-\u{1F1FF}]|\u{FE0F}|\u{FE0E}|\u{200D}|\u{20E3}/gu;

/** The text without emoji, which a voice would read out as "smiling face", and without the gaps they leave. */
function spokenText(text: string): string {
  return text
    .replace(PICTOGRAPHS, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ([.,!?;:])/g, '$1')
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .trim();
}

/** The most characters in one part. Kokoro reads 510 phonemes at once and drops the rest without a word. */
const MOST_AT_ONCE = 300;

// The marks that may close a quote after a sentence's end are few, so the look back has a limit. The stop after a title
// ends no sentence: "Dr. Smith" is read as one.
const SENTENCE_END = /(?<=[.!?…]["'”’)\]]{0,4})(?<!\b(?:Dr|Mr|Mrs|Ms)\.)[^\S\n]+|\n+/iu;
const CLAUSE_END = /(?<=[,;:—–])\s+/u;

/** Joins pieces with a space into runs of at most `max` characters; a longer piece stands alone. */
function pack(max: number) {
  return (runs: string[], piece: string): string[] => {
    const last = runs.at(-1);
    if (last !== undefined && last.length + 1 + piece.length <= max) runs[runs.length - 1] = `${last} ${piece}`;
    else runs.push(piece);
    return runs;
  };
}

/** A word in pieces of at most `max` characters, never through the middle of a symbol. */
function cutWord(word: string, max: number): string[] {
  if (word.length <= max) return [word];
  const pieces = [''];
  for (const symbol of word) {
    if (pieces[pieces.length - 1].length + symbol.length > max) pieces.push('');
    pieces[pieces.length - 1] += symbol;
  }
  return pieces;
}

/** A sentence longer than `max`: cut at clause punctuation, then between words, then inside a word that long. */
function splitLong(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  return sentence
    .split(CLAUSE_END)
    .flatMap(clause =>
      clause.length <= max
        ? [clause]
        : clause
            .split(/\s+/)
            .flatMap(word => cutWord(word, max))
            .reduce(pack(max), [])
    )
    .reduce(pack(max), []);
}

/** A longer first sentence starts with its opening clauses: the first part is what the listener waits for. */
const MOST_FIRST = 100;

/** The opening clauses of `sentence` up to `max` characters (at least one), and the rest. */
function openingClauses(sentence: string, max: number): [string, string | undefined] {
  const clauses = sentence.split(CLAUSE_END);
  let opening = clauses[0];
  let used = 1;
  while (used < clauses.length && opening.length + 1 + clauses[used].length <= max) {
    opening = `${opening} ${clauses[used]}`;
    used++;
  }
  return [opening, used < clauses.length ? clauses.slice(used).join(' ') : undefined];
}

/**
 * The words in parts, in order, losing nothing: cut at sentence ends, then at clauses, then between words. Each part
 * is at most twice as long as the one before, so it is ready before that one has been played.
 */
export function voicePasses(text: string, maxChars: number = MOST_AT_ONCE): string[] {
  const sentences = spokenText(text)
    .split(SENTENCE_END)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  if (!sentences.length) return [];
  const [head, ...tail] = sentences;
  const [opening, restOfHead] = head.length > MOST_FIRST ? openingClauses(head, MOST_FIRST) : [head, undefined];
  const passes = splitLong(opening, maxChars);
  const pieces = [...(restOfHead ? [restOfHead] : []), ...tail].flatMap(piece => splitLong(piece, maxChars));
  let open = false;
  for (const piece of pieces) {
    const last = passes[passes.length - 1];
    const limit = Math.min(maxChars, 2 * (passes.at(-2)?.length ?? last.length));
    if (open && last.length + 1 + piece.length <= limit) passes[passes.length - 1] = `${last} ${piece}`;
    else {
      passes.push(piece);
      open = true;
    }
  }
  return passes;
}
