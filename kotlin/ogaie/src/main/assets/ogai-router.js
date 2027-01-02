// Generated from packages/router by native/router/build.mjs. Do not edit: change the TypeScript.
var OGAIRouter = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // native/router/entry.ts
  var entry_exports = {};
  __export(entry_exports, {
    engines: () => engines,
    plan: () => plan,
    ranOn: () => ranOn,
    version: () => version
  });

  // packages/router/src/engine/contract.ts
  var ENGINE_DEVICES = [
    "cuda",
    "metal",
    "rocm",
    "vulkan",
    "sycl",
    "opencl",
    "directml",
    "webgpu",
    "ane",
    "hexagon",
    "tensor-tpu",
    "mediatek-apu",
    "samsung-npu",
    "intel-npu",
    "amd-npu",
    "edgetpu",
    "cpu"
  ];

  // packages/router/src/engine/ranking.ts
  var rows = (deviceClass, type, source, ...order) => order.map(([runtime, device], i) => ({ deviceClass, type, runtime, device, rank: i + 1, source }));
  var ENGINE_RANKING_SEED = [
    // chat
    // A1; ANE (ANEMLL) last: Metal answers 2.4x faster with a 6x faster first word; the ANE is for low power or a busy
    // GPU, which the request asks for with prefer_devices (OVERNIGHT 2026-12-27 L1118, L1204).
    ...rows(
      "mac-apple-silicon",
      "chat",
      "A1 OVERNIGHT-L1118 L1204",
      ["mlx", "metal"],
      ["llama.cpp", "metal"],
      ["anemll", "ane"]
    ),
    // A3: MLX-Swift won on Qwen (61.2 tok/s); LiteRT-LM was measured on Gemma only (55.4 vs MLX 47.5), so MLX leads
    // until a family-aware row says otherwise.
    ...rows("iphone", "chat", "A3", ["mlx", "metal"], ["litert-lm", "metal"], ["llama.cpp", "metal"], ["coreml", "ane"]),
    // Intel Lunar Lake (Arc 140V + AI Boost NPU) is this class: chat on the GPU, the NPU only when asked
    // (Vulkan 55.6 vs NPU 11.7 tok/s, L1019; routed both ways on build 8, L1190; OVERNIGHT 2026-12-27).
    ...rows(
      "amd-intel-gpu-pc",
      "chat",
      "V1 OVERNIGHT-L1019 L1190",
      ["llama.cpp", "vulkan"],
      ["llama.cpp", "rocm"],
      ["llama.cpp", "intel-npu"]
    ),
    // L2: one request at a time, llama.cpp is as fast or faster than vLLM, and it reads GGUF; on our RTX PRO 6000,
    // Qwen3-4B, one request: llama.cpp Q8_0 225 vs vLLM FP8 203 tok/s (benchmarks/data/parallel-serving.csv). vLLM is
    // next on the same card; it leads when many requests run at once (throughput.ts).
    ...rows("nvidia-pc", "chat", "L2 BENCH-vllm-rtxpro6000", ["llama.cpp", "cuda"], ["vllm", "cuda"]),
    ...rows("x86-cpu", "chat", "I1", ["ik_llama.cpp", "cpu"], ["llama.cpp", "cpu"]),
    // Our core on the Hexagon NPU leads: on the S25 Ultra it ties Genie on prompt reading (4,519 vs 4,545 tok/s) and
    // writes 25% faster (134 vs 109 tok/s); Genie was dropped from the product (OVERNIGHT 2026-12-27 L382-387).
    // Snapdragon 8 Gen 2/3: the Hexagon build reads prompts 5-10x faster than the GPU, 12-25x the CPU (L1197); S24 long prompt: first word 0.97 vs 6.5 s on the CPU, writing 48.5 vs 40 (L977).
    // Without the NPU, the CPU writes fastest: S24U, Gemma 3 1B, same prompts, all answers right: llama.cpp CPU 60.6,
    // LiteRT GPU 45.6, llama.cpp OpenCL 42.9, LiteRT CPU 34.4 tok/s (L1238; LiteRT GPU over its CPU also L999).
    // Measured on a 1B model with short prompts: bigger models may favour the GPU.
    ...rows(
      "snapdragon-phone",
      "chat",
      "Q3 Q4 M1 OVERNIGHT-L382 L977 L1197 L1238 L999",
      ["llama.cpp", "hexagon"],
      ["litert-lm", "hexagon"],
      ["llama.cpp", "cpu"],
      ["litert-lm", "opencl"],
      ["llama.cpp", "opencl"],
      ["mnn", "opencl"],
      ["litert-lm", "cpu"],
      ["mnn", "cpu"]
    ),
    // Mali (Tab S10+, G720): llama.cpp on the CPU reads prompts faster than any Vulkan tile shape (287 vs 151 tok/s)
    // and LiteRT's GPU is below llama.cpp (OVERNIGHT 2026-12-27 L1202). This NPU build answers wrong (L1001), so it
    // is last until a build answers right.
    ...rows(
      "mediatek-phone",
      "chat",
      "OVERNIGHT-L1202 L1001",
      ["llama.cpp", "cpu"],
      ["llama.cpp", "vulkan"],
      ["litert-lm", "opencl"],
      ["litert-lm", "cpu"],
      ["litert-lm", "mediatek-apu"]
    ),
    // Tensor G5: the NPU answers right but writes 2-3.4x slower than the CPU (11.1 vs 38 tok/s L935, 17.1 vs 36.9
    // L976); a ~1,960-token prompt ties (4.0 vs 4.1 s, L971) (OVERNIGHT 2026-12-27).
    // The NPU has no row, so it comes after the CPU and after the GPUs in the default order.
    // Same model and prompts (Gemma 3 1B): llama.cpp's CPU writes fastest, 33.9 on the Pixel 9 Pro (G4) and 35.7 on
    // the Pixel 10 Pro (G5), against LiteRT GPU 25.6 / 16.8 and LiteRT CPU 19.3 / 22.8 tok/s (L1238).
    ...rows(
      "pixel-tensor",
      "chat",
      "OVERNIGHT-L935 L976 L971 L1238",
      ["llama.cpp", "cpu"],
      ["litert-lm", "cpu"],
      ["litert-lm", "opencl"]
    ),
    // Exynos 2400 (S24, Xclipse 940), Gemma 3 1B, every answer right: llama.cpp CPU 45.6, LiteRT GPU 31.7, LiteRT CPU
    // 30.6, llama.cpp Vulkan 28.5 tok/s, Vulkan's first word ~5x the CPU's (OVERNIGHT 2026-12-27 L1254).
    ...rows(
      "exynos-phone",
      "chat",
      "OVERNIGHT-L1254",
      ["llama.cpp", "cpu"],
      ["litert-lm", "opencl"],
      ["litert-lm", "cpu"],
      ["llama.cpp", "vulkan"]
    ),
    ...rows("win-npu-snapdragon", "chat", "Q5", ["llama.cpp", "hexagon"], ["llama.cpp", "cpu"]),
    ...rows("win-npu-intel", "chat", "O1", ["openvino", "intel-npu"]),
    ...rows("win-npu-amd", "chat", "F1", ["fastflowlm", "amd-npu"], ["llama.cpp", "vulkan"]),
    // embeddings
    // Snapdragon (Nord 5): search on the NPU takes 26-30 ms a passage against 60-66 on the CPU (OVERNIGHT 2026-12-27 L1070).
    ...rows("snapdragon-phone", "embed", "OVERNIGHT-L1070", ["llama.cpp", "hexagon"], ["llama.cpp", "cpu"]),
    // image
    ...rows("mac-apple-silicon", "image", "D1", ["mlx", "metal"], ["sd.cpp", "metal"]),
    ...rows("iphone", "image", "D2", ["coreml", "ane"]),
    ...rows("snapdragon-phone", "image", "D3 D4", ["qnn", "hexagon"], ["litert", "opencl"]),
    // video
    ...rows("mac-apple-silicon", "video", "W1", ["mlx", "metal"], ["sd.cpp", "metal"]),
    // speech to text
    ...rows("mac-apple-silicon", "stt", "S1", ["coreml", "ane"], ["mlx", "metal"], ["whisper.cpp", "metal"]),
    ...rows("iphone", "stt", "S1 S2", ["coreml", "ane"]),
    ...rows("nvidia-pc", "stt", "S3 S5", ["onnxruntime", "cuda"]),
    ...rows("x86-cpu", "stt", "S4 S5", ["onnxruntime", "cpu"], ["whisper.cpp", "cpu"]),
    // text to speech
    ...rows("iphone", "tts", "T1", ["coreml", "ane"]),
    ...rows("snapdragon-phone", "tts", "T2", ["sherpa-onnx", "cpu"]),
    ...rows("mediatek-phone", "tts", "T2", ["sherpa-onnx", "cpu"]),
    ...rows("pixel-tensor", "tts", "T2", ["sherpa-onnx", "cpu"]),
    ...rows("exynos-phone", "tts", "T2", ["sherpa-onnx", "cpu"]),
    ...rows("x86-cpu", "tts", "T2 T3", ["sherpa-onnx", "cpu"], ["onnxruntime", "cpu"])
  ];

  // packages/router/src/engine/throughput.ts
  var rows2 = (deviceClass, type, source, ...order) => order.map(([runtime, device], i) => ({ deviceClass, type, runtime, device, rank: i + 1, source }));
  var ENGINE_THROUGHPUT_SEED = [
    // L2: at one request vLLM and llama.cpp are close; as requests grow vLLM's total tokens a second climbs while
    // llama.cpp's stays about flat, even tuned for parallel slots. BENCH-vllm-rtxpro6000 (Qwen3-4B, RTX PRO 6000):
    // at 64 requests vLLM FP8 8,217 vs llama.cpp Q8_0 with 64 slots 1,932 tok/s (benchmarks/data/parallel-serving.csv).
    ...rows2("nvidia-pc", "chat", "L2 BENCH-vllm-rtxpro6000", ["vllm", "cuda"], ["llama.cpp", "cuda"]),
    ...rows2("amd-intel-gpu-pc", "chat", "L2", ["vllm", "rocm"], ["llama.cpp", "rocm"], ["llama.cpp", "vulkan"])
  ];
  var THROUGHPUT_FROM_CONCURRENCY = 4;

  // packages/router/src/engine/step-time.ts
  var ENGINE_SPEED_SEED = [
    {
      deviceClass: "snapdragon-phone",
      type: "chat",
      runtime: "llama.cpp",
      device: "hexagon",
      readTokS: 4276,
      writeTokS: 70.1,
      source: "benchmarks/data/snapdragon.csv S24 Ultra"
    },
    {
      deviceClass: "snapdragon-phone",
      type: "chat",
      runtime: "llama.cpp",
      device: "cpu",
      readTokS: 277,
      writeTokS: 54,
      source: "benchmarks/data/snapdragon.csv S24 Ultra"
    },
    {
      deviceClass: "snapdragon-phone",
      type: "chat",
      runtime: "llama.cpp",
      device: "opencl",
      readTokS: 588,
      writeTokS: 26.2,
      source: "benchmarks/data/snapdragon.csv S24 Ultra"
    },
    {
      deviceClass: "pixel-tensor",
      type: "chat",
      runtime: "llama.cpp",
      device: "cpu",
      readTokS: 386,
      writeTokS: 36.9,
      source: "tpu13-pre + tpu11-g5 Pixel 10, in app"
    },
    {
      deviceClass: "pixel-tensor",
      type: "chat",
      runtime: "litert-lm",
      device: "tensor-tpu",
      readTokS: 458,
      writeTokS: 17.1,
      source: "tpu13-pre + tpu11-g5 Pixel 10, in app"
    },
    {
      deviceClass: "exynos-phone",
      type: "chat",
      runtime: "llama.cpp",
      device: "cpu",
      readTokS: 239,
      writeTokS: 43.1,
      source: "lgpu-cli-e1s Galaxy S24 (Exynos 2400)"
    },
    {
      deviceClass: "exynos-phone",
      type: "chat",
      runtime: "llama.cpp",
      device: "vulkan",
      readTokS: 723,
      writeTokS: 29.9,
      source: "lgpu-cli-e1s Galaxy S24 (Exynos 2400)"
    },
    // Tensor G6 (Pixel 11, build CD1A.261005.003, Android 17), 28 Dec 2026, 256-token prompt / 256-token reply.
    // TPU = Google AI Edge Gallery 1.0.25 benchmark with Google's own G6 builds (p11requeue Gallery runs);
    // CPU = OGAI-E llama.cpp pack, llama-bench pp256/tg256 (h2h-p11-1646). Gemma 4 E2B: the TPU wins reading AND writing.
    {
      deviceClass: "pixel-tensor",
      chip: "tensor-g6",
      model: "gemma-4-e2b",
      type: "chat",
      runtime: "litert-lm",
      device: "tensor-tpu",
      readTokS: 5816,
      writeTokS: 44.6,
      source: "Gallery 1.0.25 Pixel 11 cubs, gemma-4-E2B-it_Google_Tensor_G6.litertlm"
    },
    {
      deviceClass: "pixel-tensor",
      chip: "tensor-g6",
      model: "gemma-4-e2b",
      type: "chat",
      runtime: "llama.cpp",
      device: "cpu",
      readTokS: 281,
      writeTokS: 20,
      source: "h2h-p11-1646 Pixel 11 cubs, gemma-4-E2B-it Q4_K_M"
    },
    {
      deviceClass: "pixel-tensor",
      chip: "tensor-g6",
      type: "chat",
      runtime: "litert-lm",
      device: "tensor-tpu",
      readTokS: 734,
      writeTokS: 34.6,
      source: "Gallery 1.0.25 Pixel 11 cubs, Gemma3-1B-IT w4a16 G6 AOT"
    },
    {
      deviceClass: "pixel-tensor",
      chip: "tensor-g6",
      type: "chat",
      runtime: "llama.cpp",
      device: "cpu",
      readTokS: 540,
      writeTokS: 56.7,
      source: "h2h-p11-1646 Pixel 11 cubs, gemma-3-1b-it Q4_0"
    }
  ];
  function pickSpeedRow(rows3, cell, runtimes) {
    const id = cell.modelId.toLowerCase();
    let best;
    let bestScore = -1;
    for (const r of rows3) {
      if (r.deviceClass !== cell.deviceClass || r.type !== cell.type || r.device !== cell.device) continue;
      if (!runtimes.includes(r.runtime)) continue;
      if (r.chip !== void 0 && r.chip !== cell.chip) continue;
      if (r.model !== void 0 && !id.includes(r.model.toLowerCase())) continue;
      const score = (r.chip === void 0 ? 0 : 2) + (r.model === void 0 ? 0 : 1);
      if (score > bestScore) {
        best = r;
        bestScore = score;
      }
    }
    return best;
  }
  var DEFAULT_STEP_REPLY_TOKENS = 256;
  var textOf = (value) => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(textOf).join(" ");
    if (value && typeof value === "object") {
      const v = value;
      return textOf(v.content ?? v.text ?? v.prompt ?? v.input ?? v.messages ?? "");
    }
    return "";
  };
  function stepShape(req) {
    const p = req.params ?? {};
    const counted = Number(p.prompt_tokens);
    const promptTokens = Number.isFinite(counted) && counted > 0 ? counted : Math.ceil(textOf(req.input.messages ?? req.input).length / 4);
    const max = Number(p.max_tokens ?? p.max_completion_tokens ?? req.input.max_tokens);
    return { promptTokens, replyTokens: Number.isFinite(max) && max > 0 ? max : DEFAULT_STEP_REPLY_TOKENS };
  }
  function expectedStepMs(shape, row, loaded) {
    return shape.promptTokens / row.readTokS * 1e3 + shape.replyTokens / row.writeTokS * 1e3 + (loaded ? 0 : row.loadMs ?? 0);
  }
  var fmt = (n) => Math.round(n).toLocaleString("en-US");
  function stepTimeReason(shape, row, loaded) {
    const ms = expectedStepMs(shape, row, loaded);
    const load = !loaded && row.loadMs ? ` + ${(row.loadMs / 1e3).toFixed(1)} s load` : "";
    return `expected ${(ms / 1e3).toFixed(1)} s: ${fmt(shape.promptTokens)} prompt tokens at ${fmt(row.readTokS)}/s + ${fmt(shape.replyTokens)} reply tokens at ${row.writeTokS}/s${load} (${row.source})`;
  }

  // packages/router/src/engine/route.ts
  var LEMONADE_FORMAT_ENGINE = { mlx: "mlx", mlpackage: "anemll" };
  function hostedEngine(step) {
    return (step.runtime === "lemonade" ? LEMONADE_FORMAT_ENGINE[step.format] : void 0) ?? step.runtime;
  }
  function effectiveSort(req, ctx) {
    return req.provider?.sort ?? ((ctx.concurrency ?? 0) >= THROUGHPUT_FROM_CONCURRENCY ? "throughput" : "speed");
  }
  var DEVICE_ORDER = ENGINE_DEVICES;
  function stepTime(req, ctx, runtime, engine, device) {
    const speed = pickSpeedRow(
      ctx.speeds ?? ENGINE_SPEED_SEED,
      {
        deviceClass: ctx.inventory.deviceClass,
        chip: ctx.inventory.chip,
        modelId: ctx.model.id,
        type: req.type,
        device
      },
      [runtime, engine]
    );
    if (!speed) return {};
    const shape = ctx.shape ?? stepShape(req);
    const loaded = !!ctx.loaded?.some((l) => l.runtime === runtime && l.device === device);
    return { expected_ms: Math.round(expectedStepMs(shape, speed, loaded)), why: stepTimeReason(shape, speed, loaded) };
  }
  function collectCandidates(req, ctx, rejected) {
    const devices = new Map(ctx.inventory.devices.map((d) => [d.device, d]));
    const candidates = [];
    for (const cap of ctx.capabilities) {
      if (!cap.types.includes(req.type)) {
        rejected.push({ runtime: cap.runtime, code: "type-unsupported" });
        continue;
      }
      const files = ctx.model.files.filter((f) => cap.formats.includes(f.format));
      if (!files.length) {
        rejected.push({ runtime: cap.runtime, code: "format-unsupported", detail: `reads ${cap.formats.join(", ")}` });
        continue;
      }
      for (const device of cap.devices) {
        const found = devices.get(device);
        if (!found) {
          rejected.push({ runtime: cap.runtime, device, code: "device-absent" });
          continue;
        }
        if (!found.usable) {
          rejected.push({ runtime: cap.runtime, device, code: "device-unusable", detail: found.reason });
          continue;
        }
        for (const file of files) {
          if (found.memoryBytes !== void 0 && file.bytes > found.memoryBytes) {
            rejected.push({
              runtime: cap.runtime,
              device,
              format: file.format,
              code: "too-big",
              detail: `${file.bytes} > ${found.memoryBytes} bytes`
            });
            continue;
          }
          const engine = hostedEngine({ runtime: cap.runtime, format: file.format });
          const row = (ctx.ranking ?? ENGINE_RANKING_SEED).find(
            (r) => r.deviceClass === ctx.inventory.deviceClass && r.type === req.type && (r.runtime === cap.runtime || r.runtime === engine) && r.device === device
          );
          const timed = stepTime(req, ctx, cap.runtime, engine, device);
          candidates.push({
            runtime: cap.runtime,
            device,
            format: file.format,
            bytes: file.bytes,
            ...row ? { rank: row.rank, source: row.source } : {},
            ...timed
          });
        }
      }
    }
    return candidates;
  }
  function applyFilters(req, candidates, rejected) {
    const prefs = req.provider ?? {};
    return candidates.filter((step) => {
      const why = req.engine && step.runtime !== req.engine && hostedEngine(step) !== req.engine || req.device && step.device !== req.device ? "not-pinned" : prefs.only?.length && !prefs.only.includes(step.runtime) ? "not-in-only" : prefs.ignore?.includes(step.runtime) ? "ignored" : null;
      if (why) {
        rejected.push({ runtime: step.runtime, device: step.device, format: step.format, code: why });
      }
      return !why;
    });
  }
  function planRoute(req, ctx) {
    const rejected = [];
    if (!ctx.model.types.includes(req.type)) {
      return {
        steps: [],
        rejected: [{ code: "model-type", detail: `${ctx.model.id} does not do ${req.type}` }],
        allowFallbacks: false
      };
    }
    const prefs = req.provider ?? {};
    const allowFallbacks = prefs.allow_fallbacks ?? !(req.engine || req.device);
    const kept = applyFilters(req, collectCandidates(req, ctx, rejected), rejected);
    const order = prefs.order ?? [];
    const bits = (step) => ctx.model.files.find((f) => f.format === step.format)?.bits ?? step.bytes;
    const throughput = ctx.throughputRanking ?? ENGINE_THROUGHPUT_SEED;
    const throughputRank = (step) => {
      const row = throughput.find(
        (r) => r.deviceClass === ctx.inventory.deviceClass && r.type === req.type && (r.runtime === step.runtime || r.runtime === hostedEngine(step)) && r.device === step.device
      );
      return row ? row.rank : 1e3 + (step.rank ?? 1e3);
    };
    const sortKey = (step) => {
      switch (effectiveSort(req, ctx)) {
        case "memory":
          return step.bytes;
        case "quality":
          return -bits(step);
        case "throughput":
          return throughputRank(step);
        default:
          return step.rank ?? Number.POSITIVE_INFINITY;
      }
    };
    const demoted = (step) => ctx.demoted?.some((d) => d.runtime === step.runtime && d.device === step.device) ? 1 : 0;
    const indexIn = (list, value) => {
      const i = list.indexOf(value);
      return i < 0 ? Number.POSITIVE_INFINITY : i;
    };
    const preferDevices = prefs.prefer_devices ?? [];
    const timeKey = (step) => effectiveSort(req, ctx) === "speed" ? step.expected_ms ?? Number.POSITIVE_INFINITY : 0;
    const keys = (step) => [
      indexIn(order, step.runtime),
      indexIn(preferDevices, step.device),
      demoted(step),
      timeKey(step),
      sortKey(step),
      DEVICE_ORDER.indexOf(step.device)
    ];
    kept.sort((a, b) => {
      const ka = keys(a);
      const kb = keys(b);
      for (let i = 0; i < ka.length; i++) {
        if (ka[i] !== kb[i]) {
          return ka[i] < kb[i] ? -1 : 1;
        }
      }
      return 0;
    });
    if (!allowFallbacks && kept.length > 1) {
      for (const step of kept.slice(1)) {
        rejected.push({ runtime: step.runtime, device: step.device, format: step.format, code: "fallbacks-off" });
      }
      return { steps: kept.slice(0, 1), rejected, allowFallbacks };
    }
    return { steps: kept, rejected, allowFallbacks };
  }

  // packages/router/src/backend-policy.ts
  function backendReasonText(reason) {
    switch (reason.code) {
      case "needs-pack":
        return "Needs the NVIDIA speed-up download";
      case "driver-too-old":
        return `Needs ${reason.driver ?? "NVIDIA"} driver ${reason.need} or newer (you have ${reason.have})`;
      case "no-device":
        return "No usable GPU found";
      case "not-installed":
        return "Not installed";
      case "failed-this-session":
        return "Stopped responding this session";
      case "not-verified":
        return "Not yet tested on this computer";
      case "probe-failed":
        return "The GPU build did not start";
    }
  }

  // packages/router/src/engine/refusal.ts
  var KNOWN_REASONS = {
    "needs-pack": true,
    "driver-too-old": true,
    "no-device": true,
    "not-installed": true,
    "failed-this-session": true,
    "probe-failed": true,
    "not-verified": true
  };
  function unavailableText(reason) {
    if ("detail" in reason && reason.detail) return reason.detail;
    return Object.hasOwn(KNOWN_REASONS, reason.code) ? backendReasonText(reason) : reason.code;
  }

  // packages/router/src/engine/hosts.ts
  function collect(offers, deviceClass) {
    const byRuntime = /* @__PURE__ */ new Map();
    for (const offer of offers) {
      const usableHere = [...offer.devices].filter(([, reason]) => !reason).map(([device]) => device);
      const key = `${offer.runtime}|${usableHere.sort((a, b) => a.localeCompare(b)).join(",")}`;
      const slot = byRuntime.get(key) ?? {
        runtime: offer.runtime,
        types: /* @__PURE__ */ new Set(),
        formats: /* @__PURE__ */ new Set(),
        devices: /* @__PURE__ */ new Map()
      };
      slot.types.add(offer.type);
      slot.formats.add(offer.format);
      for (const [device, reason] of offer.devices) {
        if (!slot.devices.has(device) || !reason) slot.devices.set(device, reason);
      }
      byRuntime.set(key, slot);
    }
    const capabilities = [];
    const unavailable = [];
    const usable = /* @__PURE__ */ new Set();
    for (const slot of byRuntime.values()) {
      const { runtime } = slot;
      const devices2 = [];
      for (const [device, reason] of slot.devices) {
        if (reason) {
          const types = [...slot.types];
          if (!unavailable.some((u) => u.runtime === runtime && u.device === device && u.types.join() === types.join()))
            unavailable.push({ runtime, device, types, reason });
        } else {
          devices2.push(device);
          usable.add(device);
        }
      }
      capabilities.push({ runtime, types: [...slot.types], formats: [...slot.formats], devices: devices2 });
    }
    const devices = [...usable].map((device) => ({ device, usable: true }));
    return { inventory: { deviceClass: deviceClass(usable), devices }, capabilities, unavailable };
  }
  var PHONE_CLASS = {
    apple: "iphone",
    qualcomm: "snapdragon-phone",
    mediatek: "mediatek-phone",
    tensor: "pixel-tensor",
    exynos: "exynos-phone",
    unknown: "snapdragon-phone"
  };
  var NOT_SHIPPED = (detail) => ({ code: "not-installed", detail });
  var m = (entries) => new Map(entries);
  var NO_HEXAGON = { code: "no-device", detail: "No QNN-ready Hexagon NPU on this phone." };
  function phoneLlamaDevices(facts) {
    if (facts.os === "ios")
      return m([
        ["metal", void 0],
        ["cpu", void 0]
      ]);
    return m([
      ["opencl", facts.opencl ? void 0 : { code: "no-device", detail: "No Adreno OpenCL on this phone." }],
      ...facts.vulkan ? [["vulkan", void 0]] : [],
      ["hexagon", facts.hexagon ? void 0 : NO_HEXAGON],
      ["cpu", void 0]
    ]);
  }
  function phoneVideoDevices(facts) {
    if (facts.os === "ios") return m([["metal", void 0]]);
    const video = facts.placements?.find((p) => p.modality === "video");
    if (video?.place === "cpu" && video.reason) {
      const reason = { code: "no-device", detail: video.reason };
      return m([
        ["vulkan", reason],
        ["opencl", reason],
        ["cpu", void 0]
      ]);
    }
    return m([
      ["vulkan", void 0],
      ["cpu", void 0]
    ]);
  }
  function phoneLiteRtDevices(facts) {
    const devices = m([
      [facts.os === "ios" ? "metal" : "opencl", void 0],
      ["cpu", void 0]
    ]);
    const npu = facts.vendor === "tensor" ? "tensor-tpu" : facts.vendor === "mediatek" ? "mediatek-apu" : void 0;
    if (npu === "tensor-tpu" && facts.tensorTpu) devices.set(npu, void 0);
    else if (npu === "tensor-tpu" && facts.tensorTpuBlocked)
      devices.set(npu, { code: "driver-too-old", detail: facts.tensorTpuBlocked });
    else if (npu)
      devices.set(npu, NOT_SHIPPED("Needs a model compiled for this NPU ahead of time; none is in the catalog yet."));
    return devices;
  }
  function phoneEngines(facts) {
    const ios = facts.os === "ios";
    const llama = phoneLlamaDevices(facts);
    const offers = [
      { type: "chat", runtime: "llama.cpp", format: "gguf", devices: llama },
      { type: "embed", runtime: "llama.cpp", format: "gguf", devices: llama },
      { type: "rerank", runtime: "llama.cpp", format: "gguf", devices: m([["cpu", void 0]]) },
      { type: "chat", runtime: "litert-lm", format: "litertlm", devices: phoneLiteRtDevices(facts) },
      // Pictures on Adreno stay on the CPU: its Vulkan driver crashes in the image model.
      {
        type: "image",
        runtime: "sd.cpp",
        format: "gguf",
        devices: ios ? m([
          ["metal", void 0],
          ["cpu", void 0]
        ]) : facts.vendor === "qualcomm" ? m([["cpu", void 0]]) : m([
          ["vulkan", void 0],
          ["cpu", void 0]
        ])
      },
      { type: "video", runtime: "sd.cpp", format: "gguf", devices: phoneVideoDevices(facts) },
      {
        type: "stt",
        runtime: "whisper.cpp",
        format: "ggml",
        devices: ios ? m([
          ["metal", void 0],
          ["cpu", void 0]
        ]) : m([["cpu", void 0]])
      },
      { type: "tts", runtime: "executorch", format: "pte", devices: m([["cpu", void 0]]) },
      ...ios ? [
        {
          type: "image",
          runtime: "coreml",
          format: "mlpackage",
          devices: m([
            ["ane", void 0],
            ["metal", void 0]
          ])
        }
      ] : [
        // MNN asks for OpenCL (Adreno or Mali) when the app's useOpenCL is on, else runs on the CPU.
        {
          type: "image",
          runtime: "mnn",
          format: "mnn",
          devices: m([
            ["cpu", void 0],
            ["opencl", void 0]
          ])
        },
        {
          type: "image",
          runtime: "qnn",
          format: "qnn-bin",
          devices: m([["hexagon", facts.hexagon ? void 0 : NO_HEXAGON]])
        }
      ]
    ];
    const host = collect(offers, () => PHONE_CLASS[facts.vendor]);
    return facts.chip ? { ...host, inventory: { ...host.inventory, chip: facts.chip } } : host;
  }
  var REPORTED = [
    [["cuda"], "cuda"],
    [["vulkan"], "vulkan"],
    [["metal", "mtl"], "metal"],
    [["opencl", "adreno"], "opencl"],
    [["htp", "hexagon", "qnn"], "hexagon"],
    [["directml", "dml"], "directml"],
    [["webgpu"], "webgpu"],
    // Core ML's own GPU count ("Core ML GPU") is the graphics chip, never the Neural Engine.
    [["core ml gpu", "coreml gpu"], "metal"],
    // The desktop voice labels its Core ML run 'Core ML' (providerLabel), with a space.
    [["coreml", "core ml", "ane"], "ane"],
    // The desktop's OpenVINO build of llama.cpp on the NPU reports 'Intel NPU'.
    [["intel npu", "openvino npu"], "intel-npu"],
    [["cpu", "blas"], "cpu"]
  ];
  function reportedDevice(backend) {
    const value = (backend?.toLowerCase() ?? "").split(", planned")[0];
    if (value.includes("device unknown")) return void 0;
    return REPORTED.find(([words]) => words.some((word) => value.includes(word)))?.[1];
  }
  var REPORTED_RUNTIMES = [
    ["executorch", "executorch"],
    ["onnx", "onnxruntime"],
    ["litert", "litert-lm"],
    ["coreml", "coreml"],
    ["qnn", "qnn"],
    ["mnn", "mnn"]
  ];
  function reportedRuntime(backend, planned) {
    const value = backend?.toLowerCase() ?? "";
    return REPORTED_RUNTIMES.find(([word]) => value.includes(word))?.[1] ?? planned;
  }
  function engineRanOn(planned, reported, device = reportedDevice(reported), engine, takeover, build) {
    const ran = device ?? "unknown";
    const runtime = reportedRuntime(engine ?? reported, planned.runtime);
    const moved = ran !== "unknown" && (ran !== planned.device || runtime !== planned.runtime);
    return {
      runtime,
      device: ran,
      ...reported ? { backend_reported: reported } : {},
      ...build ? { build } : {},
      planned: { runtime: planned.runtime, device: planned.device },
      fallback_from: moved || takeover ? [
        {
          ...planned,
          reason: takeover ?? `${planned.runtime} on ${planned.device} did not take the work; the next step ran it`
        }
      ] : []
    };
  }
  var PHONE_NPU = {
    apple: "ane",
    qualcomm: "hexagon",
    tensor: "tensor-tpu",
    mediatek: "mediatek-apu",
    exynos: "samsung-npu",
    unknown: void 0
  };
  function phoneReportedDevice(facts, backend) {
    const value = backend?.trim().toLowerCase() ?? "";
    if (value === "gpu") return facts.os === "ios" ? "metal" : "opencl";
    if (value === "npu") return PHONE_NPU[facts.vendor];
    return reportedDevice(backend);
  }
  var FAMILIES = {
    npu: ["intel-npu", "amd-npu", "ane", "hexagon", "tensor-tpu", "mediatek-apu", "samsung-npu", "edgetpu"],
    gpu: ["cuda", "metal", "rocm", "vulkan", "sycl", "opencl", "directml", "webgpu"]
  };
  function readChipFamily(request, engines2) {
    const word = request.device;
    if (word !== "npu" && word !== "gpu") return { request };
    const known = /* @__PURE__ */ new Set([
      ...engines2.inventory.devices.filter((d) => d.usable).map((d) => d.device),
      ...engines2.unavailable.map((u) => u.device)
    ]);
    const device = FAMILIES[word].find((d) => known.has(d));
    const { device: _word, ...rest } = request;
    const provider = { ...request.provider, allow_fallbacks: true, ...device ? { prefer_devices: [device] } : {} };
    return { request: { ...rest, provider }, family: { word, ...device ? { device } : {} } };
  }
  function missedChip(family, type, ran, engines2) {
    if (family.device === ran.device) return void 0;
    const kind = family.word === "npu" ? "NPU" : "GPU";
    const pair = family.device && engines2.unavailable.find((u) => u.device === family.device && u.types.includes(type));
    const reason = !pair ? family.device ? `Nothing runs ${type} on the ${family.device} here.` : `This computer has no ${kind} engine for ${type}.` : unavailableText(pair.reason);
    return { runtime: pair ? pair.runtime : ran.runtime, device: family.device ?? ran.device, reason };
  }

  // native/router/entry.ts
  function hostFor(input) {
    const engines2 = phoneEngines(input.facts);
    const carried = new Set(input.runtimes);
    return { ...engines2, capabilities: engines2.capabilities.filter((c) => carried.has(c.runtime)) };
  }
  function filesFor(input) {
    return input.files?.length ? input.files : [{ format: "gguf", bytes: 0 }];
  }
  function plan(json) {
    const input = JSON.parse(json);
    const engines2 = hostFor(input);
    const asked = { ...input.request, input: input.request.input ?? {} };
    const { request, family } = readChipFamily(asked, engines2);
    const type = request.type;
    const result = planRoute(request, {
      model: { id: request.model, types: [type], files: filesFor(input) },
      capabilities: engines2.capabilities,
      inventory: engines2.inventory,
      ranking: ENGINE_RANKING_SEED,
      demoted: input.demoted
    });
    const unavailable = engines2.unavailable.filter((u) => u.types.includes(type)).map((u) => ({
      runtime: u.runtime,
      device: u.device,
      code: "device-unusable",
      detail: "detail" in u.reason && u.reason.detail ? u.reason.detail : u.reason.code
    }));
    return JSON.stringify({
      steps: result.steps,
      rejected: [...result.rejected, ...unavailable],
      allowFallbacks: result.allowFallbacks,
      deviceClass: engines2.inventory.deviceClass,
      ...family ? { family } : {}
    });
  }
  function ranOn(json) {
    const input = JSON.parse(json);
    const device = phoneReportedDevice(input.facts, input.ran.backend) ?? input.ran.device;
    const record = engineRanOn(input.ran, input.ran.backend, device);
    const fallback_from = [...input.tried, ...record.fallback_from];
    if (input.family) {
      const miss = missedChip(
        input.family,
        input.type,
        { runtime: record.runtime, device: record.device === "unknown" ? input.ran.device : record.device },
        hostFor(input)
      );
      if (miss) fallback_from.push(miss);
    }
    return JSON.stringify({ ...record, planned: input.planned, fallback_from });
  }
  function engines(json) {
    return JSON.stringify(hostFor(JSON.parse(json)));
  }
  var version = "0.6.2";
  return __toCommonJS(entry_exports);
})();
