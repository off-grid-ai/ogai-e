// "Use fastest settings" on a phone: the device and backend tables and the rules on top of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pkg = { ...require('../lib/fastest.js') };
const {
  planMobileFastestSettings,
  classifyMobileDevice,
  fastestBenchedBackend,
  wrongBenchedBackends,
  unmeasuredBenchedBackends,
  prefersQ4_0
} = pkg;

const DEVICES = {
  elite8: { platform: 'android', totalRamGb: 12, hasNpu: true, hasAdreno: true },
  midAdreno: { platform: 'android', totalRamGb: 8, hasNpu: false, hasAdreno: true },
  maliPhone: { platform: 'android', totalRamGb: 8, hasNpu: false, hasAdreno: false },
  lowRam: { platform: 'android', totalRamGb: 4, hasNpu: true, hasAdreno: true },
  iphone17ProMax: { platform: 'ios', totalRamGb: 12, hasNpu: false, hasAdreno: false },
  iphone12: { platform: 'ios', totalRamGb: 4, hasNpu: false, hasAdreno: false }
};

test('each phone lands in its device class', () => {
  assert.equal(classifyMobileDevice(DEVICES.elite8), 'android-npu');
  assert.equal(classifyMobileDevice(DEVICES.midAdreno), 'android-adreno');
  assert.equal(classifyMobileDevice(DEVICES.maliPhone), 'android-low-ram');
  assert.equal(classifyMobileDevice(DEVICES.lowRam), 'android-low-ram');
  assert.equal(classifyMobileDevice(DEVICES.iphone17ProMax), 'iphone-recent');
  assert.equal(classifyMobileDevice(DEVICES.iphone12), 'iphone-older');
});

test('an iPhone starts on Metal', () => {
  assert.equal(planMobileFastestSettings({ device: DEVICES.iphone17ProMax }).backend, 'metal');
});

test('Android starts on the CPU and moves only to a backend its class may bench', () => {
  assert.equal(planMobileFastestSettings({ device: DEVICES.midAdreno }).backend, 'cpu');
  assert.equal(planMobileFastestSettings({ device: DEVICES.midAdreno, benchedBackend: 'opencl' }).backend, 'opencl');
  // No NPU on this phone: a stale HTP result is ignored.
  assert.equal(planMobileFastestSettings({ device: DEVICES.midAdreno, benchedBackend: 'htp' }).backend, 'cpu');
  assert.equal(planMobileFastestSettings({ device: DEVICES.lowRam, benchedBackend: 'htp' }).backend, 'cpu');
});

test('MTP stays off by default with a draft length of 3; the person can turn it on and set the length', () => {
  const base = { device: DEVICES.elite8 };
  const plan = planMobileFastestSettings(base);
  assert.deepEqual([plan.mtp, plan.mtpDraftTokens], [false, 3]);
  const own = planMobileFastestSettings({ ...base, overrides: { mtp: true, mtpDraftTokens: 5 } });
  assert.deepEqual([own.mtp, own.mtpDraftTokens], [true, 5]);
});

test("the person's own choices win over the table", () => {
  const plan = planMobileFastestSettings({
    device: DEVICES.elite8,
    benchedBackend: 'htp',
    overrides: { backend: 'cpu' }
  });
  assert.equal(plan.backend, 'cpu');
});

test('the benchmark keeps the fastest backend that ran and falls back when none did', () => {
  assert.equal(
    fastestBenchedBackend(
      [
        { backend: 'cpu', tokensPerSecond: 11.2 },
        { backend: 'htp', tokensPerSecond: 19.5 },
        { backend: 'opencl', tokensPerSecond: null }
      ],
      'cpu'
    ),
    'htp'
  );
  assert.equal(fastestBenchedBackend([{ backend: 'htp', tokensPerSecond: null }], 'cpu'), 'cpu');
  assert.equal(fastestBenchedBackend([], 'cpu'), 'cpu');
});

test('a chip that starts its answer sooner wins over one that writes a little faster', () => {
  const cpu = { backend: 'cpu', tokensPerSecond: 45.2, readTokensPerSecond: 330, answer: ' Lisbon.' };
  const gpu = { backend: 'opencl', tokensPerSecond: 44.8, readTokensPerSecond: 500, answer: ' Lisbon.' };
  assert.equal(fastestBenchedBackend([cpu, gpu], 'cpu'), 'opencl');
  // Quick to start but much slower to write: the whole turn still takes longer.
  assert.equal(fastestBenchedBackend([cpu, { ...gpu, tokensPerSecond: 20 }], 'cpu'), 'cpu');
  // One chip was not timed reading: only writing can be compared.
  assert.equal(fastestBenchedBackend([cpu, { ...gpu, readTokensPerSecond: null }], 'cpu'), 'cpu');
  // A wrong answer does not win, however soon it starts.
  assert.equal(fastestBenchedBackend([cpu, { ...gpu, answer: ' quiet and the first bus' }], 'cpu'), 'cpu');
});

test('a faster chip that answers wrongly does not win, and is named', () => {
  const garbled = [
    { backend: 'cpu', tokensPerSecond: 11, answer: ' Lisbon. In the' },
    { backend: 'htp', tokensPerSecond: 20, answer: ' Lisbon. In' },
    { backend: 'opencl', tokensPerSecond: 30, answer: ' </function> </map>' }
  ];
  assert.equal(fastestBenchedBackend(garbled, 'cpu'), 'htp');
  assert.deepEqual(wrongBenchedBackends(garbled), ['opencl']);
});

test('a chip that says the word and then repeats the page until it is cut off does not win', () => {
  const cpu = { backend: 'cpu', tokensPerSecond: 45, answer: ' Lisbon.\nThe secret word' };
  const ranOn = `The secret word is Lisbon. ${'In morning the baker opens shop, lights oven. '.repeat(90)}`;
  const results = [cpu, { backend: 'npu', tokensPerSecond: 52.4, answer: ranOn }];
  assert.equal(fastestBenchedBackend(results, 'cpu'), 'cpu');
  assert.deepEqual(wrongBenchedBackends(results), ['npu']);
  // A whole sentence is still right: an engine without a token limit answers with one.
  const sentence = [cpu, { backend: 'npu', tokensPerSecond: 52.4, answer: 'The secret word is Lisbon.' }];
  assert.equal(fastestBenchedBackend(sentence, 'cpu'), 'npu');
});

test('a model that loses the fact on the CPU too blames no chip, and a chip that says the same can still win', () => {
  const same = [
    { backend: 'cpu', tokensPerSecond: 11, answer: ' a secret.' },
    { backend: 'opencl', tokensPerSecond: 30, answer: ' a secret. ' }
  ];
  assert.equal(fastestBenchedBackend(same, 'cpu'), 'opencl');
  const differs = [same[0], { ...same[1], answer: ' the the the' }];
  assert.equal(fastestBenchedBackend(differs, 'cpu'), 'cpu');
  assert.deepEqual(wrongBenchedBackends(differs), []);
});

test('a chip that could not be measured is not called wrong, and a wrong one is not called unmeasured', () => {
  const results = [
    { backend: 'cpu', tokensPerSecond: 11, answer: ' Lisbon.' },
    { backend: 'htp', tokensPerSecond: 20.8, answer: ' AI is reshaping the world' },
    { backend: 'opencl', tokensPerSecond: null }
  ];
  assert.deepEqual(wrongBenchedBackends(results), ['htp']);
  assert.deepEqual(unmeasuredBenchedBackends(results), ['opencl']);
  assert.equal(fastestBenchedBackend(results, 'cpu'), 'cpu');
  // The CPU is what the phone falls back to, so it is never a chip that is left out.
  assert.deepEqual(unmeasuredBenchedBackends([{ backend: 'cpu', tokensPerSecond: null }]), []);
});

test('Q4_0 is preferred on Android CPU and HTP only', () => {
  assert.equal(prefersQ4_0('android', 'cpu'), true);
  assert.equal(prefersQ4_0('android', 'htp'), true);
  assert.equal(prefersQ4_0('android', 'opencl'), false);
  assert.equal(prefersQ4_0('ios', 'metal'), false);
});
