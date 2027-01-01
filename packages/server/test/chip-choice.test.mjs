// An app's view of the chips: what it shows is what a load does, and only a person or a failed chip names one.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cardFor, cardsSaid, ChipChoice, Drivers, linuxDriverVersion, nvidiaSmi } from '../dist/index.js';

const onLinux = { skip: process.platform !== 'linux' && 'the fake engines are shell scripts' };
const dirs = [];
afterEach(() => dirs.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

class Known extends Drivers {
  constructor(nvidia, intelNpu = null) {
    super();
    Object.assign(this, { nvidia, intelNpu });
  }
  hasNvidia() {
    return this.nvidia !== null;
  }
}

const TWO_CARDS = 'CUDA0: First (24000 MiB, 1000 MiB free)\\n  CUDA1: Second (48000 MiB, 47000 MiB free)';
/** Engines here: each folder under `bin`, with the card its program lists. `null` is a program that will not start. */
function here({ nvidia = null, cards = {}, backend = 'cuda', pack = { offered: true, installed: true } } = {}) {
  const engineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-chips-'));
  dirs.push(engineDir);
  fs.writeFileSync(path.join(engineDir, 'engine.json'), JSON.stringify({ backend }));
  for (const [folder, card] of Object.entries(cards)) {
    const at = path.join(engineDir, 'bin', folder, `${folder.split('-')[0]}-server`);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    const list = ['Available devices:', ...(card ? [`  ${card}`] : []), ''].join('\\n');
    const says = card === null ? 'exit 1' : `printf '${list}'`;
    fs.writeFileSync(at, `#!/bin/sh\n${says}\n`, { mode: 0o755 });
  }
  return new ChipChoice(() => ({ engineDir, pack }), new Known(nvidia));
}
const CHAT = { 'llama-cuda': TWO_CARDS, llama: 'Vulkan0: First (24000 MiB, 1000 MiB free)', 'llama-cpu': '' };

test('left alone, a load is not told a chip: the load itself tries the best ones first', onLinux, async () => {
  const plan = await here({ nvidia: '580.82.07', cards: CHAT }).plan('llm', 'auto');
  assert.deepEqual([plan.chip, plan.planned, plan.why, plan.load], ['cuda', 'cuda', undefined, {}]);
});

test('no card: the processor is what comes first, with the reason, and still nothing is forced', onLinux, async () => {
  const plan = await here({ cards: { llama: '', 'llama-cpu': '' } }).plan('llm', 'auto');
  assert.deepEqual([plan.chip, plan.why, plan.load], ['cpu', { code: 'no-device' }, {}]);
});

test(
  'what the person chose is named, with the next chips behind it, and the processor alone when they chose that',
  onLinux,
  async () => {
    const chips = here({ nvidia: '580.82.07', cards: CHAT });
    assert.deepEqual((await chips.plan('llm', 'vulkan')).load, { device: 'vulkan', allow_fallbacks: true });
    assert.deepEqual((await chips.plan('llm', 'cpu')).load, { device: 'cpu', gpu_layers: 0 });
  }
);

test('a chip that stopped answering is left for the next one, and is still named as the plan', onLinux, async () => {
  const chips = here({ nvidia: '580.82.07', cards: CHAT });
  chips.failed('llm', 'cuda');
  const next = await chips.plan('llm', 'auto');
  assert.deepEqual(
    [next.chip, next.planned, next.load],
    ['vulkan', 'cuda', { device: 'vulkan', allow_fallbacks: true }]
  );
  chips.leaveGpus('llm');
  assert.deepEqual((await chips.plan('llm', 'cuda')).load, { device: 'cpu', gpu_layers: 0 });
  assert.deepEqual((await chips.plan('grounding', 'auto')).load, {}, 'other work keeps its chips');
  chips.tryAgain('llm');
  assert.deepEqual((await chips.plan('llm', 'auto')).load, {});
});

test(
  'a driver too old is said with both versions; one that hides its version is judged by the engine',
  onLinux,
  async () => {
    const old = (await here({ nvidia: '510.47.03', cards: CHAT }).choices()).llm.find(({ value }) => value === 'cuda');
    assert.deepEqual(old.reason, { code: 'driver-too-old', have: '510.47.03', need: '525.60.13' });
    const silent = await here({ nvidia: 'unknown', cards: CHAT }).plan('llm', 'auto');
    assert.equal(silent.chip, 'cuda');
  }
);

test(
  'an NVIDIA engine that will not start with its driver there failed by itself, and was the plan',
  onLinux,
  async () => {
    const plan = await here({ nvidia: '580.82.07', cards: { ...CHAT, 'llama-cuda': null } }).plan('llm', 'auto');
    assert.deepEqual([plan.chip, plan.planned, plan.why], ['vulkan', 'cuda', { code: 'probe-failed' }]);
  }
);

test('with two cards a chat is planned for the largest, whichever the engine lists first', onLinux, async () => {
  const card = await here({ nvidia: '580.82.07', cards: CHAT }).chatCard();
  assert.deepEqual(card, { chip: 'cuda', memory: { totalMB: 48000, freeMB: 47000 } });
});

test('the chip inside the processor is no card to plan for beside a separate one', onLinux, async () => {
  const plannedFor = async (...names) => {
    const lines = names.map((name, at) => `Vulkan${at}: ${name}`).join('\\n  ');
    return (await here({ backend: 'vulkan', cards: { llama: lines } }).chatCard()).memory.totalMB;
  };
  const inside = [
    'AMD Ryzen 9 9950X 16-Core Processor (RADV RAPHAEL_MENDOCINO)',
    'AMD Radeon(TM) Graphics',
    'AMD Radeon 780M Graphics (RADV PHOENIX)',
    'Intel(R) UHD Graphics 770',
    'Intel(R) Graphics (RPL-S)',
    'Intel(R) Arc(TM) 140V GPU (16GB)'
  ].map(name => `${name} (64046 MiB, 64010 MiB free)`);
  const separate = [
    'NVIDIA GeForce RTX 4090',
    'AMD Radeon RX 7900 XTX (RADV NAVI31)',
    'Intel(R) Arc(TM) B580 Graphics'
  ];
  for (const chip of inside)
    for (const card of separate)
      assert.equal(await plannedFor(chip, `${card} (24000 MiB, 20000 MiB free)`), 24000, `${card} beside ${chip}`);
  assert.equal(await plannedFor(inside[0]), 64046, 'alone, it is the one a chat uses');
});

test('nvidia-smi names every card, and each kind of work finds its own in any order', () => {
  const cards = cardsSaid('24576, 900\r\n16384, 16000\n[N/A], [N/A]\n\n');
  const [big, free] = [
    { totalMB: 24576, freeMB: 900 },
    { totalMB: 16384, freeMB: 16000 }
  ];
  assert.deepEqual(
    cards.map(({ memory }) => memory),
    [big, free]
  );
  for (const listed of [cards, [...cards].reverse()]) {
    assert.deepEqual(cardFor('chat size', listed), big);
    for (const work of ['chat room', 'picture']) assert.deepEqual(cardFor(work, listed), free);
  }
  assert.equal(cardFor('picture', cardsSaid('no devices were found')), undefined);
});

test('speech can’t list cards, so the chat engine for the same chip answers for it', onLinux, async () => {
  const without = here({ backend: 'vulkan', cards: { llama: '', 'llama-cpu': '', whisper: '', 'whisper-cpu': '' } });
  assert.equal((await without.plan('stt', 'auto')).chip, 'cpu');
  const cards = { llama: CHAT.llama, whisper: '', 'whisper-cpu': '' };
  assert.equal((await here({ backend: 'vulkan', cards }).plan('stt', 'auto')).chip, 'vulkan');
});

test('without an engine there is nothing to run on, and it says so from the files alone', async () => {
  const chips = here();
  assert.equal(chips.hasEngine('image'), false);
  assert.deepEqual((await chips.plan('image', 'auto')).steps, []);
  assert.deepEqual(chips.small('embeddings', 'auto'), ['cpu']);
});

test('the driver’s version is read from what the Linux kernel says of it', () => {
  const said = name => `NVRM version: NVIDIA UNIX ${name}  Release Build\nGCC version:  gcc version 12.3.0\n`;
  assert.equal(linuxDriverVersion(said('x86_64 Kernel Module  550.54.14')), '550.54.14');
  assert.equal(linuxDriverVersion(said('Open Kernel Module for x86_64  580.82.07')), '580.82.07');
  assert.equal(linuxDriverVersion('no driver here'), null);
});

test('nvidia-smi is run from where the driver puts it, never from PATH', () => {
  const has =
    (...files) =>
    file =>
      files.includes(file);
  assert.equal(nvidiaSmi('linux', has('/usr/local/nvidia/bin/nvidia-smi')), '/usr/local/nvidia/bin/nvidia-smi');
  assert.equal(nvidiaSmi('linux', has('/home/someone/bin/nvidia-smi')), undefined);
  assert.equal(nvidiaSmi('darwin', has('/usr/bin/nvidia-smi')), undefined);
});
