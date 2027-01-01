/**
 * A chip is compared with the CPU by the scores it gives each next word, not by judging an answer.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pkg = { ...require('../lib/agreement.js'), ...require('../lib/fastest.js') };
const {
  AGREEMENT_READS,
  AGREEMENT_STEPS,
  AGREEMENT_TEXT,
  AGREEMENT_TOP_WORDS,
  compareWithCpu,
  fastestBenchedBackend,
  wrongBenchedBackends
} = pkg;

/** A model's scores over 60 words, from the raw numbers a chip computes. */
const scores = logits => {
  const sum = logits.reduce((all, value) => all + Math.exp(value), 0);
  return logits
    .map((value, id) => ({ id, prob: Math.exp(value) / sum }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, AGREEMENT_TOP_WORDS);
};
const logits = step =>
  Array.from({ length: 60 }, (_, id) => 4 * Math.sin(id * 1.7 + step * 0.9) + (id === (step * 7) % 60 ? 6 : 0));
const cpu = Array.from({ length: 26 }, (_, step) => scores(logits(step)));
const chip = change => cpu.map((_, step) => scores(logits(step).map((value, id) => change(value, id, step))));

test('the same numbers agree exactly', () => {
  assert.deepEqual(compareWithCpu(cpu, cpu), { steps: 26, sameWord: 1, meanKl: 0, maxKl: 0, agrees: true });
});

test('a chip that only rounds differently agrees', () => {
  const result = compareWithCpu(
    cpu,
    chip((value, id, step) => value + 0.15 * Math.sin(id * 31 + step))
  );
  assert.equal(result.agrees, true);
  assert.ok(result.meanKl > 0 && result.meanKl < 0.03, `mean KL ${result.meanKl}`);
});

test('a chip that computes something else does not agree', () => {
  assert.equal(
    compareWithCpu(
      cpu,
      chip((_, id, step) => 4 * Math.sin(id * 2.9 + step * 5))
    ).agrees,
    false
  );
});

test('a chip right on a fresh read and wrong once it carries on does not agree', () => {
  const result = compareWithCpu(
    cpu,
    chip((value, id, step) => (step < 3 ? value : id === 0 ? 20 : 0))
  );
  assert.equal(result.agrees, false);
});

test('a chip right at one length and far out at another does not agree', () => {
  assert.equal(
    compareWithCpu(
      cpu,
      chip((value, id, step) => (step === 1 ? value + (id === 8 ? 5 : 0) : value))
    ).agrees,
    false
  );
});

test('the average alone would have let that one length through', () => {
  const result = compareWithCpu(
    cpu,
    chip((value, id, step) => (step === 1 ? value + (id === 8 ? 5 : 0) : value))
  );
  assert.ok(result.meanKl < 0.06 && result.maxKl > 0.5, JSON.stringify(result));
});

test('the scores decide, whatever the chip said: a faster chip that differs is wrong and does not win', () => {
  const agreement = compareWithCpu(
    cpu,
    chip((_, id, step) => 4 * Math.sin(id * 2.9 + step * 5))
  );
  const results = [
    { backend: 'cpu', tokensPerSecond: 10, readTokensPerSecond: 100 },
    { backend: 'htp', tokensPerSecond: 40, readTokensPerSecond: 400, agreement }
  ];
  assert.deepEqual(wrongBenchedBackends(results), ['htp']);
  assert.equal(fastestBenchedBackend(results, 'cpu'), 'cpu');
  results[1].agreement = compareWithCpu(cpu, cpu);
  assert.deepEqual(wrongBenchedBackends(results), []);
  assert.equal(fastestBenchedBackend(results, 'cpu'), 'htp');
});

test('a chip that stops, or gives numbers that are not numbers, does not agree', () => {
  assert.equal(compareWithCpu(cpu, cpu.slice(0, 20)).agrees, false);
  assert.equal(
    compareWithCpu(
      cpu,
      cpu.map(step => step.map(score => ({ ...score, prob: NaN })))
    ).agrees,
    false
  );
});

test('a chip sure of one wrong word does not agree, however short its list', () => {
  const sure = cpu.map((step, i) => (i === 1 ? [{ id: 99, prob: 1 }] : step));
  const result = compareWithCpu(cpu, sure);
  assert.equal(result.agrees, false);
  assert.ok(result.maxKl > 5, JSON.stringify(result));
});

test('with nothing from the CPU there is no verdict', () => {
  assert.equal(compareWithCpu([], cpu), null);
  assert.equal(compareWithCpu([[]], cpu), null);
});

test('the fixed text is long enough for every read and step, and never repeats a sentence', () => {
  const sentences = AGREEMENT_TEXT.split(/[.?!]/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  assert.equal(new Set(sentences).size, sentences.length);
  // Under one token a word would be needed for it to be too short.
  assert.ok(AGREEMENT_TEXT.split(/\s+/).length * 1.1 > Math.max(...AGREEMENT_READS) + AGREEMENT_STEPS);
});
