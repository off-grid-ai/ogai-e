// How Kokoro reads English: numbers, times, money and titles written out the way they are said, then eSpeak NG's
// phonemes in the symbols it was trained on. From kokoro-js by hexgrad and Xenova (Apache-2.0), so a voice says every
// sentence as it did there.
import { soundsOf } from './espeak.js';

function spokenTime(time: string): string {
  const [hour, minute = 0] = time.split(':').map(Number);
  if (minute === 0) return `${hour} o'clock`;
  return minute < 10 ? `${hour} oh ${minute}` : `${hour} ${minute}`;
}

/** 1984 as "19 84", 1905 as "19 oh 5", 1900s as "19 hundreds". 2005 and 987 are read as they are. */
function spokenYear(written: string): string {
  const year = Number.parseInt(written.slice(0, 4), 10);
  const century = written.slice(0, 2);
  const rest = year % 100;
  const many = written.endsWith('s') ? 's' : '';
  if (year < 1100 || year % 1000 < 10) return written;
  if (year % 1000 >= 100) {
    if (rest === 0) return `${century} hundred${many}`;
    if (rest < 10) return `${century} oh ${rest}${many}`;
  }
  return `${century} ${rest}${many}`;
}

function spokenMoney(written: string): string {
  const dollars = written.startsWith('$');
  const unit = dollars ? 'dollar' : 'pound';
  const amount = written.slice(1);
  // "$2 million" keeps its words.
  if (Number.isNaN(Number(amount))) return `${amount} ${unit}s`;
  if (!amount.includes('.')) return `${amount} ${unit}${amount === '1' ? '' : 's'}`;
  const [whole = '', part = ''] = amount.split('.');
  const small = Number.parseInt(part.padEnd(2, '0'), 10);
  const [one, more] = dollars ? ['cent', 'cents'] : ['penny', 'pence'];
  return `${whole} ${unit}${whole === '1' ? '' : 's'} and ${small} ${small === 1 ? one : more}`;
}

function spokenDecimal(written: string): string {
  const [whole, digits = ''] = written.split('.');
  return `${whole} point ${[...digits].join(' ')}`;
}

type Rule = [RegExp, string | ((found: string) => string)];
const apply = (text: string, rules: readonly Rule[]): string =>
  rules.reduce((done, [from, to]) => done.replace(from, to as string), text);

/** In this order: each rule reads what the ones before it wrote. */
const WRITTEN_OUT: readonly Rule[] = [
  [/[‘’]/g, "'"],
  [/«/g, '“'],
  [/»/g, '”'],
  [/[“”]/g, '"'],
  [/\(/g, '«'],
  [/\)/g, '»'],
  [/、/g, ', '],
  [/。/g, '. '],
  [/！/g, '! '],
  [/，/g, ', '],
  [/：/g, ': '],
  [/；/g, '; '],
  [/？/g, '? '],
  [/[^\S \n]/g, ' '],
  [/ {2,}/, ' '],
  [/(?<=\n) +(?=\n)/g, ''],
  [/\bD[Rr]\.(?= [A-Z])/g, 'Doctor'],
  [/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister'],
  [/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss'],
  [/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs'],
  [/\betc\.(?! [A-Z])/gi, 'etc'],
  [/\b(y)eah?\b/gi, "$1e'a"],
  [/(?<!\.)\b\d{4}s?\b(?!\.\d)/g, spokenYear],
  [/(?<![:.])\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, spokenTime],
  [/(?<=\d),(?=\d)/g, ''],
  [/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b/gi, spokenMoney],
  [/(?<!\d)\d+\.\d+|\.\d+/g, spokenDecimal],
  [/(?<=\d)-(?=\d)/g, ' to '],
  [/(?<=\d)S/g, ' S'],
  [/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S"],
  [/(?<=X')S\b/g, 's'],
  [/(?:[A-Za-z]\.){2,} [a-z]/g, letters => letters.replaceAll('.', '-')],
  [/(?<=[A-Z])\.(?=[A-Z])/gi, '-']
];

/** eSpeak's symbols as Kokoro has them, and its own name as people say it. */
const TO_KOKORO: readonly Rule[] = [
  // Older eSpeaks say `oː` here, newer ones `ɔː`.
  [/kəkˈ[oɔ]ːɹoʊ/g, 'kˈoʊkəɹoʊ'],
  [/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ'],
  [/ʲ/g, 'j'],
  [/r/g, 'ɹ'],
  [/x/g, 'k'],
  [/ɬ/g, 'l'],
  [/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' '],
  [/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z']
];

const MARKS = /(?<!\s)\s*[;:,.!?¡¿—…"«»“”(){}[\]][\s;:,.!?¡¿—…"«»“”(){}[\]]*/g;

/** The text as American (`en-us`) or British (`en`) phonemes. The marks stay where they are: they shape the voice. */
export async function englishPhonemes(
  program: string,
  accent: 'en-us' | 'en',
  text: string,
  signal: AbortSignal
): Promise<string> {
  const written = apply(text, WRITTEN_OUT).trim();
  const parts: Promise<string>[] = [];
  let at = 0;
  const say = (words: string): void => {
    if (words) parts.push(soundsOf(program, accent, words, signal).then(plainSounds));
  };
  for (const { 0: marks, index } of written.matchAll(MARKS)) {
    say(written.slice(at, index));
    parts.push(Promise.resolve(marks));
    at = index + marks.length;
  }
  say(written.slice(at));
  const said = apply((await Promise.all(parts)).join(''), TO_KOKORO);
  return (accent === 'en-us' ? said.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di') : said).trim();
}

/** eSpeak writes a clause to a line, with `_` between phonemes. */
const plainSounds = (ipa: string): string =>
  ipa
    .replaceAll('_', '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ');
