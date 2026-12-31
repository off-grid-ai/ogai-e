// Text to the sounds a voice model reads. Kokoro was trained on eSpeak NG's phonemes for every language but English,
// and every Piper voice on eSpeak NG's phonemes of its own. These are the steps around eSpeak itself.

/** eSpeak's primary and secondary stress marks, written before a phoneme. */
const STRESS_MARKS = new Set(['ˈ', 'ˌ']);

/** The longest start of `text` made only of characters in `set`. */
function leadingRun(text: string, set: ReadonlySet<string>): string {
  let run = '';
  for (const char of text) {
    if (!set.has(char)) break;
    run += char;
  }
  return run;
}

/** The longest end of `text` made only of characters in `set`. */
function trailingRun(text: string, set: ReadonlySet<string>): string {
  const chars = [...text];
  let start = chars.length;
  while (start > 0 && set.has(chars[start - 1] ?? '')) start -= 1;
  return chars.slice(start).join('');
}

/** eSpeak's multi-letter phonemes → Kokoro's single symbols (misaki `EspeakG2P.e2m`). */
const ESPEAK_TO_KOKORO: Readonly<Record<string, string>> = {
  aɪ: 'I',
  aʊ: 'W',
  dz: 'ʣ',
  dʒ: 'ʤ',
  eɪ: 'A',
  oʊ: 'O',
  əʊ: 'Q',
  ss: 'S',
  ts: 'ʦ',
  tʃ: 'ʧ',
  ɔɪ: 'Y'
};

/**
 * One clause of eSpeak IPA, phonemes separated by `_` (`b_ɔ̃_ʒ_ˈu_ʁ`), as Kokoro reads it
 * (`bɔ̃ʒˈuʁ`): multi-letter phonemes become Kokoro's symbols, eSpeak's language flags, hyphens and line breaks go.
 */
export function kokoroPhonemes(espeakIpa: string): string {
  return (
    espeakIpa
      // Language-switch flags (`(en)` around a borrowed word): misaki's `remove-flags`.
      .replace(/\([a-z-]+\)/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .map(word =>
        word
          .split('_')
          .map(phoneme => {
            const stress = leadingRun(phoneme, STRESS_MARKS);
            const sound = phoneme.slice(stress.length);
            return stress + (ESPEAK_TO_KOKORO[sound] ?? sound);
          })
          .join('')
          .replace(/-/g, '')
      )
      .filter(Boolean)
      .join(' ')
  );
}

/** Punctuation Kokoro reads as pauses and intonation; eSpeak drops it, so it is kept aside. */
const KOKORO_PUNCTUATION = /[.,!?;:…—–"«»“”()¡¿]+/u;

/** Punctuation that opens what follows it (« ¿ ¡ “ and an opening parenthesis). */
const OPENING_PUNCTUATION = new Set(['«', '¿', '¡', '“', '(']);

/** Kokoro's vocabulary has no parentheses or en dashes: misaki reads them as « » and —. */
const kokoroPunctuation = (marks: string): string => marks.replace(/\(/g, '«').replace(/\)/g, '»').replace(/–/g, '—');

export interface PhonemeSegment {
  /** Punctuation that opens these words (`¿`, `«`). */
  readonly lead: string;
  readonly words: string;
  /** Punctuation after these words (`,`, `?`, `...`). */
  readonly punctuation: string;
}

/**
 * Text cut into word runs with the punctuation around each, so a phonemizer that drops punctuation
 * (eSpeak) can phonemize the words and Kokoro still hears the commas, questions and full stops.
 */
export function phonemeSegments(text: string): PhonemeSegment[] {
  const segments: PhonemeSegment[] = [];
  const pattern = new RegExp(`([^${KOKORO_PUNCTUATION.source.slice(1, -2)}]*)(${KOKORO_PUNCTUATION.source})?`, 'gu');
  let lead = '';
  for (const [, guardedWords = '', marks = ''] of guardNumbers(text).matchAll(pattern)) {
    const words = unguardNumbers(guardedWords);
    if (!words.trim() && !marks) continue;
    const opening = trailingRun(marks, OPENING_PUNCTUATION);
    const closing = marks.slice(0, marks.length - opening.length);
    const previous = segments.at(-1);
    if (!words.trim()) {
      // Marks with no words of their own: closing ones end the run before them ("Bonjour! ?"),
      // opening ones open the next run (a reply that starts with « or ¿).
      if (previous) {
        segments[segments.length - 1] = {
          ...previous,
          punctuation: previous.punctuation + kokoroPunctuation(closing)
        };
        lead += opening;
      } else {
        lead += marks;
      }
      continue;
    }
    segments.push({
      lead: kokoroPunctuation(lead),
      words: words.trim(),
      punctuation: kokoroPunctuation(closing)
    });
    lead = opening;
  }
  return segments;
}

// A comma or full stop between digits is part of the number ("3,14", "1.000"): eSpeak reads it as
// the decimal or grouping separator only when the number reaches it whole.
const NUMBER_COMMA = '\uE000';
const NUMBER_STOP = '\uE001';

function guardNumbers(text: string): string {
  return text.replace(
    /(\d)([.,])(?=\d)/g,
    (_, digit: string, mark: string) => digit + (mark === ',' ? NUMBER_COMMA : NUMBER_STOP)
  );
}

function unguardNumbers(text: string): string {
  return text.replaceAll(NUMBER_COMMA, ',').replaceAll(NUMBER_STOP, '.');
}

/** Join phonemized segments the way misaki does: punctuation attached to its words, one space. */
export function joinPhonemeSegments(
  segments: readonly { lead: string; phonemes: string; punctuation: string }[]
): string {
  return segments
    .map(({ lead, phonemes, punctuation }) => `${lead}${phonemes}${punctuation}`)
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** eSpeak's `_`-separated IPA as Piper reads it: the phonemes as eSpeak wrote them (Piper voices were
 *  trained on them unchanged), without language flags, hyphens or line breaks. */
export function piperPhonemes(espeakIpa: string): string {
  return espeakIpa
    .replace(/\([a-z-]+\)/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.replace(/[_-]/g, ''))
    .filter(Boolean)
    .join(' ');
}

/** Piper's model input (piper `phonemes_to_ids`): `^`, the pad, every phoneme code point (NFD)
 *  followed by the pad, then `$`. Code points the voice does not know are skipped. */
export function piperPhonemeIds(phonemes: string, idMap: Readonly<Record<string, readonly number[]>>): number[] {
  const pad = idMap._ ?? [0];
  const ids = [...(idMap['^'] ?? []), ...pad];
  for (const phoneme of phonemes.normalize('NFD')) {
    const mapped = idMap[phoneme];
    if (mapped) ids.push(...mapped, ...pad);
  }
  ids.push(...(idMap.$ ?? []));
  return ids;
}
