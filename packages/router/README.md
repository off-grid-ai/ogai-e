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

## What's inside

- `planRoute` and `runRoute` turn one request into ranked steps and run them, with every skipped option and the
  reason in `plan.rejected`.
- `ENGINE_RANKING_SEED` holds the fastest engine per device and job, from published benchmarks you can check in
  [RUNTIMES.md](RUNTIMES.md).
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

The full request and reply format is in [docs/API.md](../../docs/API.md).
