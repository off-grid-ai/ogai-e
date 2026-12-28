// Many requests at once, for real: the scheduler, planRoute and scheduleRoute run as shipped. Only the device is fake:
// a boundary that holds each request until the test (or a short timer) lets it finish, and counts how many ran at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createScheduler,
  engineCapacity,
  scheduleRoute,
  ranOnWithLease,
  leaseHeaders,
  schedulerErrorResponse,
  planRoute,
  EngineStepError,
  SchedulerBusyError,
  VLLM_DEFAULT_MAX_NUM_SEQS
} from '../dist/index.mjs';

/** A fake chip: run() holds until finish() (or `ms` passes), and it records the most requests it held at once. */
class Device {
  constructor(name, ms) {
    this.name = name;
    this.ms = ms;
    this.running = 0;
    this.peak = 0;
    this.started = [];
    this.waiting = [];
  }
  run(label) {
    this.running += 1;
    this.peak = Math.max(this.peak, this.running);
    this.started.push(label);
    return new Promise(resolve => {
      const done = () => {
        this.running -= 1;
        resolve(`${label} on ${this.name}`);
      };
      if (this.ms !== undefined) setTimeout(done, this.ms);
      else this.waiting.push(done);
    });
  }
  /** Let the oldest held request finish. */
  finish() {
    this.waiting.shift()?.();
  }
}

const step = (runtime, device, bytes = 0) => ({ runtime, device, format: 'gguf', bytes });
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async (n = 5) => {
  for (let i = 0; i < n; i++) await tick();
};

test('engine capacity: llama.cpp slots, vLLM batching, sd.cpp one at a time, speech by RAM', () => {
  assert.equal(engineCapacity({ runtime: 'llama.cpp', type: 'chat', device: 'cuda', slots: 8 }).capacity, 8);
  assert.equal(engineCapacity({ runtime: 'llama.cpp', type: 'chat', device: 'cuda' }).capacity, 1);
  assert.equal(engineCapacity({ runtime: 'vllm', type: 'chat', device: 'cuda' }).capacity, VLLM_DEFAULT_MAX_NUM_SEQS);
  assert.equal(engineCapacity({ runtime: 'vllm', type: 'chat', device: 'cuda', maxBatch: 64 }).capacity, 64);
  assert.equal(engineCapacity({ runtime: 'sd.cpp', type: 'image', device: 'cuda', slots: 4 }).capacity, 1);
  assert.equal(engineCapacity({ runtime: 'whisper.cpp', type: 'stt', device: 'cpu', totalRamGb: 64 }).capacity, 4);
  assert.equal(engineCapacity({ runtime: 'whisper.cpp', type: 'stt', device: 'cpu', totalRamGb: 8 }).capacity, 1);
  assert.equal(engineCapacity({ runtime: 'openvino', type: 'chat', device: 'intel-npu' }).capacity, 1);
  assert.equal(engineCapacity({ runtime: 'onnxruntime', type: 'embed', device: 'cpu' }).capacity, 1);
});

test('200 simultaneous calls on a 4-slot llama.cpp lane: never more than 4 at once, every one answered', async () => {
  // A held device and an injected clock: the test decides when each request finishes and what time it is, so the
  // order and the waits are the same on every run, however busy the machine is.
  const gpu = new Device('cuda');
  let clock = 0;
  const scheduler = createScheduler({
    lanes: [{ id: 'llama.cpp@cuda', runtime: 'llama.cpp', device: 'cuda', capacity: 4, maxQueued: 1000 }],
    maxQueued: 1000,
    now: () => clock,
    timers: null
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const results = new Array(200);
  let answered = 0;
  const all = Promise.all(
    Array.from({ length: 200 }, (_, i) =>
      scheduleRoute(scheduler, plan, () => gpu.run(`r${i}`)).then(r => {
        results[i] = r;
        answered += 1;
      })
    )
  );
  await settle();
  while (answered < 200) {
    assert.ok(gpu.running > 0 && gpu.running <= 4, `${gpu.running} running with ${answered} answered`);
    clock += 1;
    gpu.finish();
    await settle();
  }
  await all;
  assert.equal(gpu.peak, 4);
  assert.deepEqual(
    gpu.started,
    Array.from({ length: 200 }, (_, i) => `r${i}`),
    'first come, first served'
  );
  assert.ok(results.every(r => r.meta.slot >= 0 && r.meta.slot < 4));
  assert.equal(new Set(results.map(r => r.meta.slot)).size, 4);
  assert.deepEqual(
    results.slice(0, 4).map(r => r.meta.queued_ms),
    [0, 0, 0, 0],
    'the first four start at once'
  );
  // Request i starts when request i-4 finishes, at clock i-3.
  results.slice(4).forEach((r, k) => assert.equal(r.meta.queued_ms, k + 1, `r${k + 4} reports its wait`));
  assert.equal(scheduler.snapshot().active, 0);
});

test('different chips at once: chat on the NPU, a picture on the GPU, embeddings on the CPU', async () => {
  const npu = new Device('intel-npu');
  const gpu = new Device('cuda');
  const cpu = new Device('cpu');
  const scheduler = createScheduler({ now: () => 0 }); // a fixed clock, so "never queued" reads exactly 0 ms
  const chat = scheduleRoute(
    scheduler,
    { steps: [step('openvino', 'intel-npu')], rejected: [], allowFallbacks: true },
    () => npu.run('chat')
  );
  const picture = scheduleRoute(
    scheduler,
    { steps: [step('sd.cpp', 'cuda')], rejected: [], allowFallbacks: true },
    () => gpu.run('picture')
  );
  const embed = scheduleRoute(
    scheduler,
    { steps: [step('onnxruntime', 'cpu')], rejected: [], allowFallbacks: true },
    () => cpu.run('embed')
  );
  await settle();
  assert.deepEqual([npu.running, gpu.running, cpu.running], [1, 1, 1], 'all three run together');
  npu.finish();
  gpu.finish();
  cpu.finish();
  const done = await Promise.all([chat, picture, embed]);
  assert.deepEqual(
    done.map(d => d.meta.device),
    ['intel-npu', 'cuda', 'cpu']
  );
  assert.ok(done.every(d => d.meta.fallback_from.length === 0 && d.meta.queued_ms === 0));
});

test('a busy first choice moves the request to the next device, and says so as a fallback', async () => {
  const gpu = new Device('cuda');
  const cpu = new Device('cpu');
  const scheduler = createScheduler({
    lanes: [{ id: 'llama.cpp@cuda', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda'), step('llama.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const exec = s => (s.device === 'cuda' ? gpu : cpu).run('x');
  const first = scheduleRoute(scheduler, plan, exec);
  await settle();
  const second = scheduleRoute(scheduler, plan, exec);
  await settle();
  assert.equal(cpu.running, 1, 'the second request runs on the CPU while the GPU is busy');
  cpu.finish();
  const moved = await second;
  assert.equal(moved.meta.device, 'cpu');
  assert.equal(moved.meta.fallback_from.length, 1);
  assert.equal(moved.meta.fallback_from[0].device, 'cuda');
  assert.match(moved.meta.fallback_from[0].reason, /llama\.cpp on cuda was busy \(1\/1 running/);
  gpu.finish();
  assert.equal((await first).meta.fallback_from.length, 0);
});

test('fallbacks off: a pinned request waits for its own device instead of moving', async () => {
  const gpu = new Device('cuda');
  const cpu = new Device('cpu');
  const scheduler = createScheduler({ lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }] });
  const exec = s => (s.device === 'cuda' ? gpu : cpu).run('x');
  const open = { steps: [step('llama.cpp', 'cuda'), step('llama.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const pinned = { ...open, allowFallbacks: false };
  const a = scheduleRoute(scheduler, open, exec);
  await settle();
  const b = scheduleRoute(scheduler, pinned, exec);
  await settle();
  assert.equal(cpu.running, 0);
  assert.equal(scheduler.snapshot().queued, 1);
  gpu.finish();
  await a;
  await settle();
  gpu.finish();
  const result = await b;
  assert.equal(result.meta.device, 'cuda');
  assert.ok(result.meta.queued_ms >= 0);
});

test('spillAfterMs: a request waits that long for its first choice before it moves', async () => {
  let clock = 0;
  const gpu = new Device('cuda');
  const cpu = new Device('cpu');
  const scheduler = createScheduler({
    now: () => clock,
    timers: null,
    spillAfterMs: 500,
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 2 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda'), step('llama.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const exec = s => (s.device === 'cuda' ? gpu : cpu).run('x');
  const runs = [
    scheduleRoute(scheduler, plan, exec),
    scheduleRoute(scheduler, plan, exec),
    scheduleRoute(scheduler, plan, exec)
  ];
  await settle();
  assert.deepEqual([gpu.running, cpu.running], [2, 0]);
  clock = 600;
  gpu.finish(); // the queue moves: the waiter takes the freed GPU slot, its own first choice
  await settle();
  assert.deepEqual([gpu.running, cpu.running], [2, 0]);
  gpu.finish();
  gpu.finish();
  await Promise.all(runs);
});

test("several GPUs: one model's requests spread over every replica, least busy first", async () => {
  const cards = [new Device('cuda:0'), new Device('cuda:1')];
  const scheduler = createScheduler({
    lanes: [
      { id: 'llama.cpp@cuda:0', runtime: 'llama.cpp', device: 'cuda', capacity: 2, pool: 'cuda:0' },
      { id: 'llama.cpp@cuda:1', runtime: 'llama.cpp', device: 'cuda', capacity: 2, pool: 'cuda:1', node: 'g2' }
    ]
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const runs = Array.from({ length: 4 }, () =>
    scheduleRoute(scheduler, plan, (_s, ctx) => cards[ctx.lane.id.endsWith('1') ? 1 : 0].run('x'))
  );
  await settle();
  assert.deepEqual(
    cards.map(c => c.running),
    [2, 2]
  );
  for (const c of cards) {
    c.finish();
    c.finish();
  }
  const metas = (await Promise.all(runs)).map(r => r.meta);
  assert.deepEqual(
    metas.map(m => m.lane),
    ['llama.cpp@cuda:0', 'llama.cpp@cuda:1', 'llama.cpp@cuda:0', 'llama.cpp@cuda:1']
  );
  assert.equal(metas[1].node, 'g2');
});

test('priorities: interactive chat starts before batch work queued earlier', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler({ lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }] });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const run = (label, priority) => scheduleRoute(scheduler, plan, () => gpu.run(label), { priority });
  const all = [run('busy', 'default'), run('batch1', 'batch'), run('batch2', 'batch'), run('chat', 'interactive')];
  await settle();
  for (let i = 0; i < 4; i++) {
    gpu.finish();
    await settle();
  }
  await Promise.all(all);
  assert.deepEqual(gpu.started, ['busy', 'chat', 'batch1', 'batch2']);
});

test('fair sharing: a caller with many requests does not lock out one with few', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler({
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1, maxQueued: 50 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const run = (label, caller) => scheduleRoute(scheduler, plan, () => gpu.run(label), { caller });
  const all = [
    run('a0', 'A'),
    run('a1', 'A'),
    run('a2', 'A'),
    run('a3', 'A'),
    run('a4', 'A'),
    run('b0', 'B'),
    run('b1', 'B')
  ];
  await settle();
  for (let i = 0; i < all.length; i++) {
    gpu.finish();
    await settle();
  }
  await Promise.all(all);
  assert.deepEqual(gpu.started, ['a0', 'b0', 'a1', 'b1', 'a2', 'a3', 'a4']);
});

test('aging: batch work waiting longer than agingMs moves up, so it is never starved', async () => {
  let clock = 0;
  const gpu = new Device('cuda');
  const scheduler = createScheduler({
    now: () => clock,
    timers: null,
    agingMs: 1000,
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const run = (label, priority) => scheduleRoute(scheduler, plan, () => gpu.run(label), { priority });
  const all = [run('busy'), run('old-batch', 'batch')];
  await settle();
  clock = 2500; // the batch request has waited 2.5 aging periods: it now ranks as interactive
  all.push(run('new-default', 'default'));
  await settle();
  gpu.finish();
  await settle();
  gpu.finish();
  await settle();
  gpu.finish();
  await Promise.all(all);
  assert.deepEqual(gpu.started, ['busy', 'old-batch', 'new-default']);
});

test('cancellation: a cancelled waiter never runs, and its turn goes to the next one', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler({ lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }] });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const controller = new AbortController();
  const busy = scheduleRoute(scheduler, plan, () => gpu.run('busy'));
  const cancelled = scheduleRoute(scheduler, plan, () => gpu.run('cancelled'), { signal: controller.signal });
  const next = scheduleRoute(scheduler, plan, () => gpu.run('next'));
  await settle();
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(scheduler.snapshot().queued, 1);
  gpu.finish();
  await settle();
  gpu.finish();
  await Promise.all([busy, next]);
  assert.deepEqual(gpu.started, ['busy', 'next']);
  await assert.rejects(scheduler.acquire({ steps: plan.steps, signal: controller.signal }), { name: 'AbortError' });
});

test('backpressure: a full lane answers 429 with Retry-After at once, a full server 503; nothing hangs', async () => {
  const gpu = new Device('cuda', 30);
  const scheduler = createScheduler({
    maxQueued: 3,
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1, maxQueued: 2 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const run = () => scheduleRoute(scheduler, plan, () => gpu.run('x'));
  const ok = [run(), run(), run()];
  const refused = await run().catch(e => e);
  assert.ok(refused instanceof SchedulerBusyError);
  assert.equal(refused.status, 429);
  assert.equal(refused.code, 'queue-full');
  assert.ok(refused.retryAfterSeconds >= 1);
  const http = schedulerErrorResponse(refused);
  assert.equal(http.status, 429);
  assert.equal(http.headers['retry-after'], String(refused.retryAfterSeconds));
  assert.equal(http.body.error.type, 'rate_limit_exceeded');
  await Promise.all(ok);
  // Another lane's waiters fill the server-wide bound: 503.
  const slow = new Device('cpu');
  const other = { steps: [step('whisper.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const held = Array.from({ length: 4 }, () => scheduleRoute(scheduler, other, () => slow.run('y')));
  await settle();
  const busy = await scheduleRoute(scheduler, other, () => slow.run('z')).catch(e => e);
  assert.equal(busy.status, 503);
  assert.equal(busy.code, 'server-busy');
  for (let i = 0; i < 4; i++) {
    slow.finish();
    await settle();
  }
  await Promise.all(held);
});

test('Retry-After grows with the measured service time and the queue ahead', async () => {
  let clock = 0;
  const gpu = new Device('cuda');
  const scheduler = createScheduler({
    now: () => clock,
    timers: null,
    lanes: [{ id: 'g', runtime: 'sd.cpp', device: 'cuda', capacity: 1, maxQueued: 1 }]
  });
  const plan = { steps: [step('sd.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const first = scheduleRoute(scheduler, plan, () => gpu.run('p1'));
  await settle();
  clock = 8000;
  gpu.finish();
  await first; // one picture took 8 s
  const running = scheduleRoute(scheduler, plan, () => gpu.run('p2'));
  const queued = scheduleRoute(scheduler, plan, () => gpu.run('p3'));
  await settle();
  const refused = await scheduleRoute(scheduler, plan, () => gpu.run('p4')).catch(e => e);
  assert.equal(refused.status, 429);
  assert.equal(refused.retryAfterSeconds, 16, 'one waiting ahead + the one running, 8 s each');
  gpu.finish();
  await settle();
  gpu.finish();
  await Promise.all([running, queued]);
});

test('maxWaitMs: a request that waits too long gets 503, with or without timers', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler({ lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }] });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const busy = scheduleRoute(scheduler, plan, () => gpu.run('busy'));
  const expired = await scheduleRoute(scheduler, plan, () => gpu.run('late'), { maxWaitMs: 20 }).catch(e => e);
  assert.equal(expired.status, 503);
  assert.equal(expired.code, 'wait-expired');
  gpu.finish();
  await busy;

  let clock = 0;
  const bare = createScheduler({
    now: () => clock,
    timers: null,
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 1 }]
  });
  const hold = scheduleRoute(bare, plan, () => gpu.run('hold'));
  const late = scheduleRoute(bare, plan, () => gpu.run('late'), { maxWaitMs: 100 }).catch(e => e);
  await settle();
  clock = 200;
  gpu.finish(); // the queue moves and finds the expired waiter
  await hold;
  assert.equal((await late).code, 'wait-expired');
});

test('memory: a model that does not fit waits, then the idle one is unloaded and the reply says so', async () => {
  const GB = 1024 ** 3;
  const gpu = new Device('cuda');
  const unloaded = [];
  const scheduler = createScheduler({
    pools: [{ id: 'cuda:0', bytes: 10 * GB }],
    lanes: [
      { id: 'llama.cpp@cuda:0', runtime: 'llama.cpp', device: 'cuda', capacity: 4, pool: 'cuda:0' },
      { id: 'sd.cpp@cuda:0', runtime: 'sd.cpp', device: 'cuda', capacity: 1, pool: 'cuda:0' }
    ],
    unload: async model => {
      await tick();
      unloaded.push(model.model);
    }
  });
  const chat = { steps: [step('llama.cpp', 'cuda', 6 * GB)], rejected: [], allowFallbacks: true };
  const picture = { steps: [step('sd.cpp', 'cuda', 6 * GB)], rejected: [], allowFallbacks: true };
  const a = scheduleRoute(scheduler, chat, () => gpu.run('chat'), { model: 'qwen' });
  await settle();
  const b = scheduleRoute(scheduler, picture, () => gpu.run('picture'), { model: 'flux' });
  await settle();
  assert.equal(gpu.running, 1, 'the picture model waits: 6 GB + 6 GB does not fit in 10 GB');
  // A second chat on the loaded model still runs: it needs no new memory.
  const a2 = scheduleRoute(scheduler, chat, () => gpu.run('chat2'), { model: 'qwen' });
  await settle();
  assert.equal(gpu.running, 2);
  gpu.finish();
  gpu.finish();
  await Promise.all([a, a2]);
  await settle(10);
  assert.deepEqual(unloaded, ['qwen']);
  gpu.finish();
  const done = await b;
  assert.equal(done.meta.loaded, true);
  assert.deepEqual(done.meta.evicted, [{ lane: 'llama.cpp@cuda:0', model: 'qwen', bytes: 6 * GB }]);
  assert.equal(scheduler.snapshot().pools[0].used, 6 * GB);
});

test('memory: a big model waiting for room is not overtaken by a smaller new load (no starvation)', async () => {
  const GB = 1024 ** 3;
  const gpu = new Device('cuda');
  const scheduler = createScheduler({
    pools: [{ id: 'p', bytes: 10 * GB }],
    lanes: [
      { id: 'a', runtime: 'llama.cpp', device: 'cuda', capacity: 4, pool: 'p' },
      { id: 'b', runtime: 'sd.cpp', device: 'cuda', capacity: 1, pool: 'p' },
      { id: 'c', runtime: 'whisper.cpp', device: 'cuda', capacity: 1, pool: 'p' }
    ]
  });
  const run = (runtime, model, gb, label) =>
    scheduleRoute(
      scheduler,
      { steps: [step(runtime, 'cuda', gb * GB)], rejected: [], allowFallbacks: true },
      () => gpu.run(label),
      { model }
    );
  const first = run('llama.cpp', 'qwen', 6, 'qwen');
  await settle();
  const big = run('sd.cpp', 'flux', 8, 'flux');
  await settle();
  const small = run('whisper.cpp', 'whisper', 3, 'whisper');
  await settle();
  assert.deepEqual(gpu.started, ['qwen'], 'the 3 GB load fits now, but the 8 GB one asked first');
  gpu.finish();
  await settle(10);
  assert.deepEqual(gpu.started, ['qwen', 'flux']);
  gpu.finish();
  await settle(10);
  gpu.finish();
  await Promise.all([first, big, small]);
  assert.deepEqual(gpu.started, ['qwen', 'flux', 'whisper']);
});

test('memory: a model larger than every pool is refused at once, never queued', async () => {
  const GB = 1024 ** 3;
  const scheduler = createScheduler({
    pools: [{ id: 'p', bytes: 8 * GB }],
    lanes: [{ id: 'a', runtime: 'llama.cpp', device: 'cuda', capacity: 1, pool: 'p' }]
  });
  const error = await scheduler.acquire({ steps: [step('llama.cpp', 'cuda', 20 * GB)], model: 'huge' }).catch(e => e);
  assert.equal(error.status, 503);
  assert.equal(error.code, 'too-big');
});

test('KV token budget: requests run together only while their tokens fit the shared pool', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler({
    lanes: [{ id: 'g', runtime: 'llama.cpp', device: 'cuda', capacity: 4, tokenBudget: 16384 }]
  });
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const runs = [10000, 4000, 9000, 2000].map((tokens, i) =>
    scheduleRoute(scheduler, plan, () => gpu.run(`t${i}`), { tokens })
  );
  await settle();
  // 10000 + 4000 fit; 9000 must wait, and 2000 may not jump ahead of it (FIFO, like the gateway limiter).
  assert.deepEqual(gpu.started, ['t0', 't1']);
  gpu.finish();
  await settle();
  assert.deepEqual(gpu.started, ['t0', 't1', 't2', 't3']);
  for (let i = 0; i < 3; i++) gpu.finish();
  await Promise.all(runs);
});

test('a failed step frees its slot and the request runs on the next one, with the failure reported', async () => {
  const cpu = new Device('cpu', 1);
  const scheduler = createScheduler();
  const plan = { steps: [step('llama.cpp', 'vulkan'), step('llama.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const result = await scheduleRoute(scheduler, plan, s => {
    if (s.device === 'vulkan') throw new EngineStepError('vulkan device lost');
    return cpu.run('x');
  });
  assert.equal(result.meta.device, 'cpu');
  assert.deepEqual(result.meta.fallback_from, [
    { engine: 'llama.cpp', device: 'vulkan', reason: 'vulkan device lost' }
  ]);
  assert.equal(scheduler.snapshot().lanes.find(l => l.id === 'llama.cpp@vulkan').active, 0);
});

test('works with planRoute: a real plan, scheduled, and ran_on gains queued_ms and slot', async () => {
  const plan = planRoute(
    { type: 'chat', model: 'qwen', input: {} },
    {
      model: { id: 'qwen', types: ['chat'], files: [{ format: 'gguf', bytes: 1 }] },
      capabilities: [{ runtime: 'llama.cpp', types: ['chat'], formats: ['gguf'], devices: ['cuda', 'cpu'] }],
      inventory: {
        deviceClass: 'nvidia-pc',
        devices: [
          { device: 'cuda', usable: true },
          { device: 'cpu', usable: true }
        ]
      }
    }
  );
  const scheduler = createScheduler({
    now: () => 0,
    laneFor: s => ({
      id: `${s.runtime}@${s.device}`,
      runtime: s.runtime,
      device: s.device,
      ...engineCapacity({ runtime: s.runtime, type: 'chat', device: s.device, slots: 2 })
    })
  });
  const lease = await scheduler.acquire({ steps: plan.steps, model: 'qwen' });
  assert.equal(lease.lane.capacity, 2);
  const ranOn = ranOnWithLease(
    { runtime: 'llama.cpp', device: 'cuda', planned: { runtime: 'llama.cpp', device: 'cuda' }, fallback_from: [] },
    lease
  );
  assert.equal(ranOn.queued_ms, 0);
  assert.equal(ranOn.slot, 0);
  assert.deepEqual(leaseHeaders(lease), {
    'x-ogai-queued-ms': '0',
    'x-ogai-slot': '0',
    'x-ogai-lane': 'llama.cpp@cuda'
  });
  lease.release();
  lease.release(); // twice is harmless
  assert.equal(scheduler.snapshot().active, 0);
});

test('drain: new requests get 503 while the running ones finish', async () => {
  const gpu = new Device('cuda');
  const scheduler = createScheduler();
  const plan = { steps: [step('llama.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  const running = scheduleRoute(scheduler, plan, () => gpu.run('x'));
  await settle();
  let drained = false;
  const done = scheduler.drain().then(() => (drained = true));
  const refused = await scheduler.acquire({ steps: plan.steps }).catch(e => e);
  assert.equal(refused.code, 'draining');
  await settle();
  assert.equal(drained, false);
  gpu.finish();
  await running;
  await done;
  assert.equal(drained, true);
});

test('mixed load: 64 at once across chat, pictures, speech and embeddings, every lane within its capacity', async () => {
  const devices = {
    chat: new Device('chat', 3),
    image: new Device('image', 8),
    stt: new Device('stt', 4),
    embed: new Device('embed', 1)
  };
  const scheduler = createScheduler({
    maxQueued: 1000,
    lanes: [
      { id: 'llama.cpp@cuda', runtime: 'llama.cpp', device: 'cuda', capacity: 8, maxQueued: 500 },
      { id: 'sd.cpp@cuda', runtime: 'sd.cpp', device: 'cuda', capacity: 1, maxQueued: 500 },
      { id: 'whisper.cpp@cpu', runtime: 'whisper.cpp', device: 'cpu', capacity: 3, maxQueued: 500 },
      { id: 'onnxruntime@cpu', runtime: 'onnxruntime', device: 'cpu', capacity: 1, maxQueued: 500 }
    ]
  });
  const kinds = [
    ['chat', step('llama.cpp', 'cuda'), 'interactive'],
    ['image', step('sd.cpp', 'cuda'), 'batch'],
    ['stt', step('whisper.cpp', 'cpu'), 'default'],
    ['embed', step('onnxruntime', 'cpu'), 'default']
  ];
  const runs = Array.from({ length: 64 }, (_, i) => {
    const [kind, s, priority] = kinds[i % 4];
    return scheduleRoute(
      scheduler,
      { steps: [s], rejected: [], allowFallbacks: true },
      () => devices[kind].run(`${kind}${i}`),
      { priority, caller: `c${i % 5}` }
    );
  });
  const results = await Promise.all(runs);
  assert.equal(results.length, 64);
  assert.deepEqual(Object.fromEntries(Object.entries(devices).map(([k, d]) => [k, d.peak])), {
    chat: 8,
    image: 1,
    stt: 3,
    embed: 1
  });
});

test('default lanes follow the kind of request: embeddings and voice on one runtime queue apart, speech by RAM', async () => {
  const cpu = new Device('cpu');
  const scheduler = createScheduler({ totalRamGb: 64 });
  const onnx = { steps: [step('onnxruntime', 'cpu')], rejected: [], allowFallbacks: true };
  const whisper = { steps: [step('whisper.cpp', 'cpu')], rejected: [], allowFallbacks: true };
  const runs = [
    scheduleRoute(scheduler, onnx, () => cpu.run('embed'), { type: 'embed' }),
    scheduleRoute(scheduler, onnx, () => cpu.run('tts'), { type: 'tts' }),
    ...Array.from({ length: 5 }, (_, i) => scheduleRoute(scheduler, whisper, () => cpu.run(`stt${i}`), { type: 'stt' }))
  ];
  await settle();
  assert.equal(cpu.running, 6, 'embed and tts run together; 4 of the 5 transcriptions run on 64 GB');
  const lanes = Object.fromEntries(scheduler.snapshot().lanes.map(l => [l.id, l.capacity]));
  assert.deepEqual(lanes, { 'embed:onnxruntime@cpu': 1, 'tts:onnxruntime@cpu': 4, 'stt:whisper.cpp@cpu': 4 });
  for (let i = 0; i < 7; i++) {
    cpu.finish();
    await settle();
  }
  await Promise.all(runs);
});

test('queue bound follows measured speed: a fast lane keeps many waiters, a slow one few, both answer 429 past it', async () => {
  let clock = 0;
  const scheduler = createScheduler({
    now: () => clock,
    timers: null,
    queueWaitBudgetMs: 10_000,
    lanes: [
      { id: 'fast', runtime: 'onnxruntime', device: 'cpu', capacity: 1 },
      { id: 'slow', runtime: 'sd.cpp', device: 'cuda', capacity: 1 }
    ]
  });
  const fast = { steps: [step('onnxruntime', 'cpu')], rejected: [], allowFallbacks: true };
  const slow = { steps: [step('sd.cpp', 'cuda')], rejected: [], allowFallbacks: true };
  // Measure: one fast request takes 100 ms, one slow request 5 s.
  const f = await scheduler.acquire({ steps: fast.steps });
  const s = await scheduler.acquire({ steps: slow.steps });
  clock = 100;
  f.release();
  clock = 5000;
  s.release();
  const hold = async plan => scheduler.acquire({ steps: plan.steps });
  const fastHeld = [await hold(fast)];
  const slowHeld = [await hold(slow)];
  const fastWaiters = Array.from({ length: 100 }, () => hold(fast).catch(e => e));
  const slowWaiters = Array.from({ length: 5 }, () => hold(slow).catch(e => e));
  await settle();
  const refusedFast = await hold(fast).catch(e => e);
  const refusedSlow = await hold(slow).catch(e => e);
  assert.equal(refusedFast.status, 429, '10 s / 100 ms = 100 waiters, then 429');
  assert.equal(refusedSlow.status, 429, 'never fewer than four turns of the slot');
  assert.equal(scheduler.snapshot().lanes.find(l => l.id === 'slow').queued, 4);
  for (const l of [...fastHeld, ...slowHeld]) l.release();
  for (const w of [...fastWaiters, ...slowWaiters]) {
    const v = await w;
    if (v.release) v.release();
  }
});
