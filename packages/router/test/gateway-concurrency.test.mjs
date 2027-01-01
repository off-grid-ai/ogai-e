// Gateway concurrency policy: single mode is today's behaviour; team mode opens llama-server
// slots over one unified KV pool and admits requests through a bounded FIFO limiter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../dist/index.js';
const {
  isGatewayMode,
  llmSlotCount,
  llmSlotPlan,
  llmParallelFlags,
  kvBytesPerToken,
  teamKvTypes,
  teamBatchFlags,
  chatRequestTokens,
  limiterAdmission,
  limiterCanStart,
  limiterQueueDepth,
  mayStartMediaWorker,
  parseGatewayLaunchOverride,
  DEFAULT_REPLY_TOKENS,
  DEFAULT_THINKING_REPLY_TOKENS,
  IMAGE_PROMPT_TOKENS
} = pkg;

test('single mode keeps exactly one llama-server slot', () => {
  assert.deepEqual(llmParallelFlags({ mode: 'single', ctxSize: 65536 }), ['--parallel', '1']);
  assert.equal(llmSlotCount({ mode: 'single', ctxSize: 65536 }), 1);
});

// Qwen3.8 4B-like hybrid: 8 full-attention layers x 8 KV heads x 128 dims.
const QWEN = { attentionLayers: 8, kvHeads: 8, keyDim: 128, valueDim: 128 };
// A dense 8B: 32 layers x 8 KV heads x 128.
const DENSE8B = { attentionLayers: 32, kvHeads: 8, keyDim: 128, valueDim: 128 };

test('KV bytes per token: layers x KV heads x dims x element bytes', () => {
  assert.equal(kvBytesPerToken(QWEN, 'f16', 'f16'), 8 * 8 * 256 * 2);
  assert.equal(kvBytesPerToken(DENSE8B, 'q8_0', 'q8_0'), 32 * 8 * 256 * (34 / 32));
});

test("without a memory reading or KV shape, up to four slots share the person's pool", () => {
  assert.deepEqual(llmParallelFlags({ mode: 'team', ctxSize: 16384, totalMemoryGb: 36 }), [
    '--parallel',
    '4',
    '--kv-unified',
    '--metrics'
  ]);
  assert.equal(llmSlotCount({ mode: 'team', ctxSize: 4096 }), 2);
  assert.equal(llmSlotCount({ mode: 'team', ctxSize: 1024 }), 1);
  assert.equal(llmSlotPlan({ mode: 'team', ctxSize: 4096 }).poolCtx, 4096);
});

// The platform table: (platform, memory GB, free MB, weights MB) -> slots, pool tokens.
const table = [
  ['16 GB Mac', 'apple-unified', 16, 9000, 2500, 4, 32768],
  ['36 GB Mac', 'apple-unified', 36, 24000, 2500, 8, 65536],
  ['128 GB Mac Ultra', 'apple-unified', 128, 90000, 2500, 16, 131072],
  ['24 GB CUDA card', 'cuda', 24, 20000, 5000, 8, 65536],
  ['48 GB CUDA card', 'cuda', 48, 44000, 5000, 16, 131072],
  ['96 GB CUDA card', 'cuda', 96, 90000, 5000, 32, 262144],
  ['CPU / Vulkan', 'other', 64, 50000, 5000, 4, 32768]
];
for (const [name, platform, totalMemoryGb, freeMemoryMB, weightsMB, slots, poolCtx] of table) {
  test(`slot table: ${name} -> ${slots} slots, ${poolCtx} pool tokens`, () => {
    const plan = llmSlotPlan({
      mode: 'team',
      ctxSize: 8192,
      platform,
      totalMemoryGb,
      freeMemoryMB,
      weightsMB,
      kvShape: DENSE8B,
      kvCacheType: 'f16',
      architecture: 'llama'
    });
    assert.equal(plan.slots, slots);
    assert.equal(plan.poolCtx, poolCtx);
    assert.ok(plan.poolCtx >= 8192, "the pool never drops below the person's context");
  });
}

test("memory too small for one more conversation keeps one slot and the person's context", () => {
  const plan = llmSlotPlan({
    mode: 'team',
    ctxSize: 16384,
    platform: 'apple-unified',
    totalMemoryGb: 16,
    freeMemoryMB: 4000,
    weightsMB: 2500,
    kvShape: DENSE8B,
    kvCacheType: 'f16'
  });
  assert.deepEqual({ slots: plan.slots, poolCtx: plan.poolCtx }, { slots: 1, poolCtx: 16384 });
});

test('a tight f16 cache moves to q8_0 for more slots; Gemma keeps f16; V is never q4_0', () => {
  const tight = llmSlotPlan({
    mode: 'team',
    ctxSize: 8192,
    platform: 'apple-unified',
    totalMemoryGb: 36,
    freeMemoryMB: 7000,
    weightsMB: 2500,
    kvShape: DENSE8B,
    kvCacheType: 'f16',
    architecture: 'llama'
  });
  assert.deepEqual(tight.kv, { k: 'q8_0', v: 'q8_0' });
  assert.deepEqual(teamKvTypes({ chosen: 'f16', architecture: 'gemma4', tight: true }), { k: 'f16', v: 'f16' });
  assert.deepEqual(teamKvTypes({ chosen: 'q4_0', tight: false }), { k: 'q4_0', v: 'q8_0' });
  assert.deepEqual(teamKvTypes({ chosen: 'q8_0', tight: true }), { k: 'q8_0', v: 'q8_0' });
});

test('team mode batches 2048 / 2048 on every backend', () => {
  for (const platform of ['cuda', 'apple-unified', 'other', undefined]) {
    assert.deepEqual(teamBatchFlags(platform), ['-b', '2048', '-ub', '2048']);
  }
});

test('DFlash drafting keeps one slot in team mode; MTP keeps its slots', () => {
  assert.equal(llmSlotCount({ mode: 'team', ctxSize: 16384, speculativeDecoding: 'dflash' }), 1);
  assert.equal(llmSlotCount({ mode: 'team', ctxSize: 16384, speculativeDecoding: 'mtp' }), 4);
});

test('token-budget admission: a slot must be free AND the tokens must fit the pool', () => {
  const base = { active: 1, queued: 0, capacity: 4, maxQueued: 16, exclusive: false, tokenBudget: 16384 };
  assert.equal(limiterAdmission({ ...base, activeTokens: 8000, requestTokens: 8000 }), 'run');
  assert.equal(limiterAdmission({ ...base, activeTokens: 9000, requestTokens: 8000 }), 'queue');
  // A request alone always starts: the engine trims what does not fit.
  assert.equal(limiterAdmission({ ...base, active: 0, activeTokens: 0, requestTokens: 99999 }), 'run');
  assert.equal(chatRequestTokens(4000, 256, 16384), 1256);
  assert.equal(chatRequestTokens(400, undefined, 16384), 1124);
  assert.equal(chatRequestTokens(400000, 4096, 16384), 16384);
});

test('limiter: run while a slot is free, queue in order behind waiters, refuse past the bound', () => {
  const base = { active: 0, queued: 0, capacity: 2, maxQueued: limiterQueueDepth(2), exclusive: false };
  assert.equal(base.maxQueued, 8);
  assert.equal(limiterAdmission(base), 'run');
  assert.equal(limiterAdmission({ ...base, active: 2 }), 'queue');
  assert.equal(limiterAdmission({ ...base, active: 1, queued: 1 }), 'queue');
  assert.equal(limiterAdmission({ ...base, active: 2, queued: 8 }), 'reject');
  assert.equal(limiterAdmission({ ...base, exclusive: true }), 'queue');
  assert.equal(limiterCanStart({ active: 1, capacity: 2, exclusive: false }), true);
  assert.equal(limiterCanStart({ active: 0, capacity: 2, exclusive: true }), false);
});

test('gateway modes', () => {
  assert.equal(isGatewayMode('team'), true);
  assert.equal(isGatewayMode('multi'), false);
});

test('team-mode table: every runtime has a row; media engines scale by RAM', () => {
  const { gatewayRuntimeTable, mediaWorkerCount } = pkg;
  assert.equal(mediaWorkerCount(8), 1);
  assert.equal(mediaWorkerCount(16), 2);
  assert.equal(mediaWorkerCount(36), 3);
  assert.equal(mediaWorkerCount(128), 4);
  const table = gatewayRuntimeTable({ chatSlots: 4, specialistSlots: 2, totalRamGb: 36 });
  assert.deepEqual(Object.fromEntries(Object.entries(table).map(([k, v]) => [k, v.concurrency])), {
    chat: 4,
    grounder: 2,
    decision: 2,
    kev: 1,
    remote: 8,
    image: 1,
    transcription: 3,
    speech: 3,
    embeddings: 1
  });
});

test('embedding batches take waiting requests in order within the text and character budgets', () => {
  const { embeddingBatchSize } = pkg;
  assert.equal(
    embeddingBatchSize([
      { texts: 1, chars: 10 },
      { texts: 3, chars: 30 }
    ]),
    2
  );
  assert.equal(
    embeddingBatchSize([
      { texts: 200, chars: 10 },
      { texts: 100, chars: 10 }
    ]),
    1
  );
  assert.equal(
    embeddingBatchSize([
      { texts: 1, chars: 100_000 },
      { texts: 1, chars: 40_000 }
    ]),
    1
  );
  // One oversized request still goes on its own.
  assert.equal(embeddingBatchSize([{ texts: 999, chars: 999_999 }]), 1);
});

test('a manual "requests at once" is used up to the memory rule\'s maximum, never past it', () => {
  const mac = {
    mode: 'team',
    ctxSize: 8192,
    platform: 'apple-unified',
    totalMemoryGb: 36,
    freeMemoryMB: 24000,
    weightsMB: 2500,
    kvShape: { attentionLayers: 32, kvHeads: 8, keyDim: 128, valueDim: 128 },
    kvCacheType: 'f16'
  };
  assert.deepEqual([llmSlotPlan(mac).slots, llmSlotPlan(mac).maxSlots], [8, 8]);
  assert.equal(llmSlotPlan({ ...mac, requestedSlots: 3 }).slots, 3);
  assert.equal(llmSlotPlan({ ...mac, requestedSlots: 3 }).poolCtx, 3 * 8192);
  assert.equal(llmSlotPlan({ ...mac, requestedSlots: 50 }).slots, 8);
  assert.equal(llmSlotPlan({ ...mac, requestedSlots: 0 }).slots, 1);
  // Without a memory reading the context rule is the maximum.
  assert.equal(llmSlotPlan({ mode: 'team', ctxSize: 16384, requestedSlots: 9 }).slots, 4);
  assert.equal(llmSlotPlan({ mode: 'single', ctxSize: 16384, requestedSlots: 9 }).slots, 1);
});

test('a cache type the person chose is kept in team mode; it moves to q8_0 only when f16 leaves one slot', () => {
  const base = {
    mode: 'team',
    ctxSize: 8192,
    platform: 'apple-unified',
    totalMemoryGb: 36,
    weightsMB: 2500,
    kvShape: DENSE8B,
    architecture: 'llama'
  };
  // Tight, but f16 still opens several slots: the explicit f16 is kept.
  const kept = llmSlotPlan({ ...base, freeMemoryMB: 7000, kvCacheType: 'f16', kvCacheTypeExplicit: true });
  assert.deepEqual(kept.kv, { k: 'f16', v: 'f16' });
  assert.ok(kept.slots > 1);
  assert.equal(kept.kvNote, undefined);
  // So tight that f16 gives one slot: q8_0, with a note saying why.
  const moved = llmSlotPlan({ ...base, freeMemoryMB: 6100, kvCacheType: 'f16', kvCacheTypeExplicit: true });
  assert.deepEqual(moved.kv, { k: 'q8_0', v: 'q8_0' });
  assert.ok(moved.slots > 1);
  assert.match(moved.kvNote, /one request at a time/);
  // Explicit q4_0 keeps V at q4_0; explicit q8_0 on Gemma stays q8_0.
  assert.deepEqual(teamKvTypes({ chosen: 'q4_0', tight: false, explicit: true }), { k: 'q4_0', v: 'q4_0' });
  assert.deepEqual(teamKvTypes({ chosen: 'q8_0', architecture: 'gemma4', tight: false, explicit: true }), {
    k: 'q8_0',
    v: 'q8_0'
  });
});

test('admission tokens: images count by their prompt cost, thinking replies get a longer default', () => {
  assert.equal(chatRequestTokens(400, undefined, 65536), 100 + DEFAULT_REPLY_TOKENS);
  assert.equal(chatRequestTokens(400, undefined, 65536, { thinking: true }), 100 + DEFAULT_THINKING_REPLY_TOKENS);
  assert.equal(chatRequestTokens(400, 50, 65536, { images: 2 }), 100 + 2 * IMAGE_PROMPT_TOKENS + 50);
  assert.equal(chatRequestTokens(400, undefined, 2048, { thinking: true }), 2048);
});

test('an extra media worker starts only with its size and a gigabyte left', () => {
  assert.equal(mayStartMediaWorker(2000, 330), true);
  assert.equal(mayStartMediaWorker(1200, 330), false);
  assert.equal(mayStartMediaWorker(undefined, 330), true);
});

test('a headless launch reads its gateway mode and requests at once from flags or the environment', () => {
  assert.deepEqual(parseGatewayLaunchOverride([], {}), { invalid: [] });
  assert.deepEqual(parseGatewayLaunchOverride([], { OFFGRID_GATEWAY_MODE: 'team', OFFGRID_GATEWAY_CLIENTS: '6' }), {
    mode: 'team',
    clients: 6,
    invalid: []
  });
  assert.deepEqual(
    parseGatewayLaunchOverride(['--gateway-mode=single', '--gateway-clients', 'auto'], {
      OFFGRID_GATEWAY_MODE: 'team'
    }),
    {
      mode: 'single',
      clients: null,
      invalid: []
    }
  );
  assert.deepEqual(parseGatewayLaunchOverride(['--gateway-mode=crowd'], { OFFGRID_GATEWAY_CLIENTS: '0' }), {
    invalid: ['gateway mode "crowd"', 'requests at once "0"']
  });
});

test('what a chat model holds grows with its files and its context, and a packed cache holds less', () => {
  const held = (context, kv) => pkg.usualChatMB({ weightsMB: 3000, context, kv });
  assert.equal(held(16384, 'f16'), 3000 + 16 * 64 + 300);
  assert.equal(held(16384, 'f16') - held(8192, 'f16'), pkg.usualContextMB(8192, 'f16'));
  assert.equal(pkg.usualContextMB(1024, 'q8_0'), 34);
  assert.ok(held(16384, 'q4_0') < held(16384, 'q8_0'));
});
