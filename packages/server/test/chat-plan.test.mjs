// How many chats a model is loaded for when the caller leaves the count to the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardFor, cardsIn, meminfoAvailableMB, planChats, vmStatAvailableMB } from '../dist/index.js';

// Qwen3-4B's shape: 36 layers, 8 KV heads of 128.
const SHAPE = { attentionLayers: 36, kvHeads: 8, keyDim: 128, valueDim: 128 };
const card = (totalGb, freeGb) => ({
  platform: 'cuda',
  totalMemoryGb: totalGb,
  freeMemoryMB: freeGb * 1024,
  weightsMB: 2500,
  kvShape: SHAPE
});
const plan = (asked, room = card(24, 22)) => planChats({ parallel: 'auto', context: 16384, ...asked }, room);

test('as many chats as the memory holds share one context, never smaller than the one asked for', () => {
  const { settings, most } = plan({});
  assert.equal(settings.parallel, 8);
  assert.equal(most, 8);
  assert.equal(settings.shared_context, true);
  assert.ok(settings.context >= 16384);
});

test('a limit of one’s own holds, up to what is safe', () => {
  assert.equal(plan({ parallel: { up_to: 2 } }).settings.parallel, 2);
  const many = plan({ parallel: { up_to: 99 } });
  assert.equal(many.settings.parallel, many.most);
});

test('without room for more, one chat keeps its whole context', () => {
  const { settings, most } = plan({}, card(8, 4));
  assert.deepEqual([settings.parallel, settings.context, most], [1, 16384, 1]);
  assert.equal('shared_context' in settings, false);
});

test('a tight memory takes a smaller format, but not from a caller who chose one or turned flash attention off', () => {
  const tight = card(24, 9);
  assert.deepEqual(plan({}, tight).settings.kv_cache, { k: 'q8_0', v: 'q8_0' });
  assert.deepEqual(plan({ kv_cache: 'f16' }, tight).settings.kv_cache, { k: 'f16', v: 'f16' });
  assert.equal(plan({ flash_attention: false }, tight).settings.kv_cache, undefined);
  const halves = { k: 'q8_0', v: 'f16' };
  assert.equal(plan({ kv_cache: halves }).settings.kv_cache, halves);
});

test('a head that writes ahead for one chat only keeps one chat', () => {
  for (const kind of ['dflash', 'eagle3']) assert.equal(plan({ speculative: { kind } }).settings.parallel, 1);
  assert.equal(plan({ speculative: { kind: 'mtp' } }).settings.parallel, 8);
});

test('free memory counts what the system would give up', () => {
  assert.equal(meminfoAvailableMB('MemTotal: 2048 kB\nMemAvailable:    1024 kB\n'), 1);
  assert.equal(meminfoAvailableMB(''), undefined);
  const mac = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                  64.
Pages purgeable:                             64.
File-backed pages:                           128.
`;
  assert.equal(vmStatAvailableMB(mac), 4);
  assert.equal(vmStatAvailableMB(''), undefined);
});

const BUSY = 'AMD Radeon RX 7900 XTX (RADV NAVI31) (24560 MiB, 900 MiB free)';
const FREE = 'AMD Radeon RX 7600 (RADV NAVI33) (8176 MiB, 7800 MiB free)';
const INSIDE = 'AMD Ryzen 9 (RADV RAPHAEL_MENDOCINO) (64046 MiB, 64010 MiB free)';
const totals = (...names) => {
  const cards = cardsIn(names.map((name, at) => `  Vulkan${at}: ${name}`).join('\n'), 'vulkan');
  return ['chat size', 'chat room', 'picture', 'speech'].map(work => cardFor(work, cards)?.totalMB);
};

test('each kind of work goes by the card its engine uses, in whatever order they are listed', () => {
  assert.deepEqual(totals(BUSY, FREE, INSIDE), [24560, 8176, 8176, 24560]);
  assert.deepEqual(totals(FREE, INSIDE, BUSY), [24560, 8176, 8176, 8176]);
  assert.deepEqual(totals(INSIDE, BUSY, FREE), [24560, 8176, 8176, 64046], 'speech takes the first, whatever it is');
});

test('with one card, every kind of work goes by that one', () => {
  for (const only of [BUSY, FREE, INSIDE]) assert.equal(new Set(totals(only)).size, 1, only);
  assert.deepEqual(totals(FREE, INSIDE), [8176, 8176, 8176, 8176]);
  assert.deepEqual(totals(), [undefined, undefined, undefined, undefined]);
});

test('chats share the one context when nobody knows what the card has free', () => {
  const { settings } = plan({}, { platform: 'other', weightsMB: 2500, kvShape: SHAPE });
  assert.deepEqual([settings.parallel, settings.context], [4, 16384]);
});
