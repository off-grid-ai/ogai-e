/**
 * Whether a chip computes the same thing as the CPU: a comparison of numbers, never a judgement of an answer.
 * Both read the same fixed text, and at each step the scores each gives the next word are compared. This is
 * llama-perplexity's --kl-divergence, over the CPU's most likely words plus everything else as one.
 *
 * One read is not enough. LFM3 on an Adreno 735 to 750 was right at most prompt lengths and wrong at 459 and
 * 461 tokens; Qwen3.5 on an Adreno 830 was right on a fresh read and wrong as soon as it carried on from one.
 * So the text is read fresh at both lengths, then carried on a word at a time.
 */

/** One possible next word and how likely it is, out of 1. */
export interface TokenScore {
  id: number;
  prob: number;
}

/** The most likely words asked for at each step. */
export const AGREEMENT_TOP_WORDS = 40;
/** Fresh reads, in tokens; the last one is then carried on. Three in a row, because some models add a token of their own. */
export const AGREEMENT_READS: readonly number[] = [459, 460, 461];
/** Steps carried on from the last read. */
export const AGREEMENT_STEPS = 24;

/**
 * How far a healthy chip may be from the CPU. A chip rounds differently, which moves the scores a little: an
 * NPU in 8-bit was 0.018 to 0.020 on average and named the same next word 91.5% of the time. Broken ones were
 * 0.28 and up. In this test, 29 Dec 2026 (Nord 5; Galaxy S22 Ultra GPU; S23 Ultra, S24, S25, S25 Ultra NPU), healthy
 * chips were 0.0015 to 0.013 on average, 0.08 at the worst step, and named the same word 85 to 100% of the time. The share of same next words is loose because 27 steps are few and near ties flip on rounding.
 * One step far out is enough to fail: averaged with the others, a chip wrong at one length would pass.
 */
export const AGREEMENT_MAX_MEAN_KL = 0.06;
export const AGREEMENT_MAX_STEP_KL = 0.5;
export const AGREEMENT_MIN_SAME_WORD = 0.75;

/** Keeps the logarithm finite for a word the chip gives no chance at all. */
const SMALLEST_PROB = 1e-6;

export interface RouteAgreement {
  steps: number;
  /** The share of steps where both name the same most likely word. */
  sameWord: number;
  meanKl: number;
  maxKl: number;
  agrees: boolean;
}

const usable = (step: readonly TokenScore[] | undefined): step is readonly TokenScore[] =>
  !!step?.length && step.every(score => Number.isFinite(score.prob) && score.prob >= 0 && score.prob <= 1.001);

/** How far `chip` is from `cpu` at one step, in nats. Infinite when the chip gave no usable scores. */
function divergence(cpu: readonly TokenScore[], chip: readonly TokenScore[] | undefined): number {
  if (!usable(chip)) return Infinity;
  const chipProb = new Map(chip.map(score => [score.id, score.prob]));
  // A word off the chip's list is no likelier than the last one on it, nor than what the list leaves over.
  const notListed = Math.min(...chip.map(score => score.prob), 1 - chip.reduce((sum, score) => sum + score.prob, 0));
  let kl = 0;
  let cpuListed = 0;
  let chipListed = 0;
  for (const { id, prob } of cpu) {
    const other = Math.max(chipProb.get(id) ?? notListed, SMALLEST_PROB);
    if (prob > 0) kl += prob * Math.log(prob / other);
    cpuListed += prob;
    chipListed += other;
  }
  const cpuRest = 1 - cpuListed;
  if (cpuRest > SMALLEST_PROB) kl += cpuRest * Math.log(cpuRest / Math.max(1 - chipListed, SMALLEST_PROB));
  return Math.max(0, kl);
}

/** Compares a chip with the CPU, step by step. Null when the CPU gave nothing to compare with. */
export function compareWithCpu(
  cpu: readonly (readonly TokenScore[])[],
  chip: readonly (readonly TokenScore[])[]
): RouteAgreement | null {
  if (!cpu.length || !cpu.every(usable)) return null;
  const top = (step: readonly TokenScore[]) => step.reduce((best, score) => (score.prob > best.prob ? score : best)).id;
  const kls = cpu.map((step, i) => divergence(step, chip[i]));
  const same = cpu.filter((step, i) => usable(chip[i]) && top(step) === top(chip[i])).length;
  const meanKl = kls.reduce((sum, kl) => sum + kl, 0) / kls.length;
  const maxKl = Math.max(...kls);
  const sameWord = same / cpu.length;
  return {
    steps: cpu.length,
    sameWord,
    meanKl,
    maxKl,
    agrees: meanKl <= AGREEMENT_MAX_MEAN_KL && maxKl <= AGREEMENT_MAX_STEP_KL && sameWord >= AGREEMENT_MIN_SAME_WORD
  };
}

/**
 * The fixed text both read: plain prose that does not repeat, so every step asks the model something. Longer than
 * the last read and its steps in any tokenizer that averages under a word a token.
 */
export const AGREEMENT_TEXT = [
  'The lighthouse on the northern point was built in 1874, after two cargo ships ran aground in the same winter.',
  'Its keeper, a quiet man named Tobias, had worked on fishing boats until his knees gave out. He climbed the ninety-one steps twice a day, once to clean the lamp and once to light it.',
  'In summer the visitors came by ferry with baskets of food and asked him the same three questions. How deep is the water? Has anyone ever fallen? Do you get lonely? He answered the first two exactly and laughed at the third.',
  'The village below had one school, two bakeries and a post office that also sold rope. On Thursdays a doctor arrived from the mainland and saw patients in the back room of the hotel. If the sea was rough, the doctor stayed the night and played cards with the owner, who nearly always lost.',
  'Children learned to swim before they could read. They knew which rocks were slippery, where the crabs hid, and why nobody should enter the caves when the tide was turning. An old map in the school showed seven caves, but the fishermen said there were nine.',
  'One October the lamp failed. Tobias found that a small brass gear had cracked, and the nearest replacement was four days away. He wrapped the gear in copper wire, turned the mechanism by hand, and counted the seconds aloud so that each flash came at the right time. His daughter Ines brought soup at midnight and took over until dawn.',
  'When the new part arrived, the engineer who fitted it asked how they had managed. Ines showed him the notebook. Every flash was written down: the hour, the minute, and whose hands were on the wheel. There were more than eleven thousand marks in it.',
  'The notebook is now kept behind glass in the museum, beside the cracked gear. Most people walk past it to look at the model ships. Those who stop to read it usually stay for a long time, and some of them go back outside to look at the light again.',
  'Today the lamp is electric and nobody lives in the tower. A computer in another city checks it every minute and sends a message if anything is wrong. The steps are still cleaned each spring by volunteers, who carry the water up in buckets because the pipes were never extended past the second floor.',
  'Ines moved to the mainland and became a teacher of mathematics. She told her students that patience is a kind of measurement, and that a careful person with a simple tool can do what a careless one cannot do with a machine.'
].join(' ');
