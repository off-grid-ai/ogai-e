# @ogai/router

Run any local AI on the fastest chip your user has, and always know where it ran.

You give it a request and what the device can do. It hands back a plan, fastest engine and chip first, then runs
it and falls back to the next step when one fails. Every answer says which engine and chip did the work and why
anything moved, so nothing falls back behind your back.

It routes chat, vision, embeddings, rerank, pictures, video, speech-to-text and text-to-speech across llama.cpp,
MLX, LiteRT, Core ML, ONNX Runtime, QNN, MNN, OpenVINO and more, on Mac, Windows, Linux, iPhone and Android. It's
plain TypeScript with zero dependencies, so it runs in Node, Electron, React Native and the browser. It's the same
router behind [Off Grid AI](https://getoffgridai.co), and it's MIT.

```bash
npm install @ogai/router
```

## Route a chat on a Mac

```ts
import { planRoute, runRoute, ENGINE_RANKING_SEED } from '@ogai/router';

const plan = planRoute(
  { type: 'chat', model: 'qwen3.5-9b', input: { messages: [{ role: 'user', content: 'hi' }] } },
  {
    model: { id: 'qwen3.5-9b', types: ['chat'], files: [{ format: 'mlx', bytes: 5.2e9 }, { format: 'gguf', bytes: 5.6e9 }] },
    capabilities: [
      { runtime: 'mlx', types: ['chat'], formats: ['mlx'], devices: ['metal'] },
      { runtime: 'llama.cpp', types: ['chat'], formats: ['gguf'], devices: ['metal', 'cpu'] },
    ],
    inventory: { deviceClass: 'mac-apple-silicon', devices: [{ device: 'metal', usable: true }, { device: 'cpu', usable: true }] },
    ranking: ENGINE_RANKING_SEED,
  },
);
const { value, meta } = await runRoute(plan, step => engines[step.runtime].run(step));
// plan.steps: mlx/metal, then llama.cpp/metal, then llama.cpp/cpu
// meta: { engine: 'mlx', device: 'metal', format: 'mlx', fallback_from: [] }
```

You write `engines`, the part that loads the model and runs it. Throw an `EngineStepError` before any output and
the router tries the next step, then lists what it skipped in `meta.fallback_from`.

## Many requests at once

Your server can take a whole team's traffic, and every request still runs on the fastest chip that's free.

```ts
import { createScheduler, scheduleRoute, engineCapacity } from '@ogai/router';

const scheduler = createScheduler({
  pools: [{ id: 'gpu0', bytes: 24e9 }],
  lanes: [
    { id: 'llama.cpp@cuda', runtime: 'llama.cpp', device: 'cuda', pool: 'gpu0', capacity: 8 },
    { id: 'sd.cpp@cuda', runtime: 'sd.cpp', device: 'cuda', pool: 'gpu0', capacity: 1 },
  ],
  unload: model => engines[model.lane].unload(model.model),
});
const { value, meta } = await scheduleRoute(scheduler, plan, step => engines[step.runtime].run(step), {
  model: 'qwen3.5-9b',
  caller: apiKey,
  priority: 'interactive',
});
// meta: { engine: 'llama.cpp', device: 'cuda', queued_ms: 0, slot: 3, lane: 'llama.cpp@cuda', fallback_from: [] }
```

- Each engine gets as many slots as it really serves: llama.cpp its `-np` slots, vLLM its batch, sd.cpp one
  picture at a time, whisper and voice one worker per request by RAM. `engineCapacity` knows the defaults.
- Different chips work at the same time, so a chat on the NPU, a picture on the GPU and embeddings on the CPU all
  run together. Lanes that share a `device` are replicas, so one model's requests spread over every GPU or node.
- When the first chip is busy, the request moves to the next one in the plan and `fallback_from` says
  `"llama.cpp on cuda was busy (8/8 running, 3 waiting)"`. Set `spillAfterMs` to wait for the fast chip a little
  first, or pin the request and it waits for its own chip.
- Chat marked `interactive` goes ahead of `batch` work, callers share each level fairly, and anything waiting
  long enough moves up, so nobody gets starved.
- It won't load a model that doesn't fit beside what's running. It unloads the idle one, oldest first, and the
  reply lists it in `evicted`. If nothing is idle yet, the request waits its turn, and a smaller one can't
  sneak in ahead of it.
- Each engine queues about 30 seconds of work at its measured speed, so a quick embeddings lane holds hundreds
  of waiters and a picture lane a handful. Past that it answers right away with 429 or 503 and a `Retry-After`
  worked out from how long requests really take here (`schedulerErrorResponse`). Nothing hangs and nothing gets dropped quietly. Cancel with an
  `AbortSignal` and the next request takes the turn.

On one RTX PRO 6000, a server built on it answers 64 mixed requests at once with chat back in 2 seconds at p95,
more than three times faster than without it ([the numbers](../../benchmarks/load/README.md)).

It has no timers or Node APIs of its own, so it runs the same in Node, React Native and an embedded JS engine.

## Serve it from Lemonade (Node)

`@ogai/router/lemonade` runs one planned step on a [Lemonade](https://github.com/lemonade-sdk/lemonade) host and
answers it the OGAI-E way: the model goes onto the planned chip, a live chat streams through with a last frame that
says where it ran, audio carries `x-ogai-ran-*` headers, and a pinned request that landed somewhere else gets a 409.
The `ogai-e` server and the Off Grid AI desktop app both answer `/v1/run` with it.

```ts
import { runOnLemonade } from '@ogai/router/lemonade';

const notDone = await runOnLemonade(host, plan.steps[0], 'chat', 'Qwen3-4B-GGUF', body, res, { canMove: true });
if (notDone) {
  // Nothing was answered yet: try plan.steps[1].
}
```

## What's inside

- `planRoute` and `runRoute` turn one request into ranked steps and run them, with every skipped option and the
  reason in `plan.rejected`.
- `ENGINE_RANKING_SEED` holds the fastest engine per device and job, from published benchmarks you can check in
  [RUNTIMES.md](RUNTIMES.md).
- `ENGINE_SPEED_SEED` and `stepShape` rank chips by how long this request should take on each: prompt tokens over
  the chip's measured read speed, plus reply tokens over its write speed, plus load time when the model isn't loaded
  there yet. On a Pixel, a long document with a short summary goes to the Tensor TPU and a chat stays on the CPU. Why
  a chip won is in `step.why` and `meta.why`.
- `desktopEngines`, `phoneEngines` and `lemonadeEngines` turn a machine's own engine scan into what the router
  reads, and `mergeHosts` and `ownEnginesFirst` put more than one host together.
- `engineRanOn`, `reportedDevice` and `processorShare` build the `ran_on` record from what the engine actually
  logged, so a quiet move to the CPU shows up in the reply.
- `readChipFamily` and `missedChip` let a caller ask for `"npu"` or `"gpu"` and say plainly why it didn't get one.
- `backendLadder` and `backendChoicesFor` give a desktop's per-job backend order and the choices to show people,
  with the reason a choice isn't available (an old driver, a missing download).
- `parseGatewayRequest`, `readGatewayRun` and the `gateway*` helpers serve `POST /v1/run` and the OpenAI routes
  from raw request bytes, so any socket can be an OpenAI-compatible server.
- `llmSlotPlan`, `limiterAdmissions` and `gatewayRuntimeTable` decide how many requests each engine serves at
  once and how the rest queue, so one machine can serve a whole team without running out of memory.
- `createScheduler` and `scheduleRoute` run many requests at once across every chip, with priorities, fair
  sharing, memory-aware loading and a clear 429 or 503 when it's full.

The full request and reply format is in [docs/API.md](../../docs/API.md).
