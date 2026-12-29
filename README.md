# OGAI-E

**[Docs & benchmarks](https://off-grid-ai.github.io/ogai-e/)**

Ship AI that runs on every device your users own, with no cloud bill and their data staying with them.

Chat, vision, search, voice, speech, pictures and video, all from one call, on Mac, Windows, Linux, iPhone and
Android. OGAI-E finds the fastest chip on each device, from a big NVIDIA card to a phone's NPU, so your app feels
instant everywhere.

It's the only engine that does all of that, and on a Snapdragon phone it reads prompts over ten times faster than
the CPU. See it next to 22 other engines in the [benchmarks](benchmarks/README.md).

It already powers [Off Grid AI](https://getoffgridai.co), and it's MIT, so it's yours to build on.

## One call, any AI

```json
{
  "type": "chat",
  "model": "lfm3",
  "engine": "llama.cpp",
  "device": "auto",
  "provider": { "order": ["mlx", "llama.cpp"], "allow_fallbacks": true, "sort": "speed" },
  "input": { "messages": [{ "role": "user", "content": "hi" }] },
  "params": { "max_tokens": 64 },
  "stream": true
}
```

Every reply tells you which engine and chip did the work (`ran_on`), so you always know your users got the
fast path. The full API is in [docs/API.md](docs/API.md).

## The best engines, all in one

You get the best open engines in the world, working together and kept up to date:

| Path | Fork of | What it runs |
|---|---|---|
| `engines/llama.cpp` | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | text, vision, embeddings, reranking: CPU, CUDA, Metal, Vulkan, OpenCL (Adreno), Hexagon NPU |
| `engines/llama.rn` | [mybigday/llama.rn](https://github.com/mybigday/llama.rn) | the same engine inside iPhone and Android apps |
| `engines/lemonade` | [lemonade-sdk/lemonade](https://github.com/lemonade-sdk/lemonade) | the desktop host: llama.cpp, sd.cpp, whisper.cpp, kokoro, residency per type |
| `engines/ort-server` | [lemonade-sdk/ort-server](https://github.com/lemonade-sdk/ort-server) | ONNX Runtime models and Windows NPUs |
| `engines/anemll` | [Anemll/Anemll](https://github.com/Anemll/Anemll) | Apple Neural Engine |
| `engines/nvq2` | ours | NVQ2, our 2-bit expert format, and phone packs |
| vLLM | [vllm-project/vllm](https://github.com/vllm-project/vllm), installed for you on first use | serving a whole team at once on NVIDIA and AMD GPUs (Linux and WSL): over 8,000 tok/s from one card, about 4x llama.cpp |

When we fix something, we send it back upstream so everyone gets it.

## Get started

```bash
npx ogai-e
```

One command and you're running on your Mac, Windows or Linux machine. It picks up your chip, downloads the engines
built for it, and serves `/v1/run` plus the OpenAI routes on `http://127.0.0.1:17878`, so any OpenAI app works
with a new base URL. Ask it for a model you don't have and it downloads it on first use:

```bash
curl http://127.0.0.1:17878/v1/run -d '{"type":"chat","model":"lfm3","input":"hi"}'
```

No Node.js? Grab the single file for your machine from the [releases](https://github.com/off-grid-ai/ogai-e/releases).
On an Apple silicon Mac or a Linux PC, `brew install off-grid-ai/tap/ogai-e` works too. Everything else is in the
[server README](packages/server/README.md).

## Put it in your app

Your app gets AI that runs on your user's own device, so you don't pay per call. Pick what you build with:

| You're building with | Add it | Guide |
|---|---|---|
| JavaScript or TypeScript | `npm install @ogai/sdk` | [npm](https://www.npmjs.com/package/@ogai/sdk) · [README](packages/sdk-js/README.md) |
| Python | `pip install ogai` | [PyPI](https://pypi.org/project/ogai/) · [README](python/README.md) |
| React Native | `npm install @ogai/react-native @ogai/llama.rn @dr.pogodin/react-native-fs` | [npm](https://www.npmjs.com/package/@ogai/react-native) · [README](packages/react-native/README.md) |
| Swift, for iPhone | `.package(url: "https://github.com/off-grid-ai/ogai-e", from: "0.1.0")` | [README](swift/README.md) |
| Kotlin, for Android | `implementation("com.github.off-grid-ai:ogai-e:kotlin-0.1.3")` | [JitPack](https://jitpack.io/#off-grid-ai/ogai-e) · [README](kotlin/README.md) |

The JavaScript and Python packages talk to the server you started above. The phone ones run the AI inside your app,
so it keeps working in airplane mode.

Already have your own engines? `npm install @ogai/router` sends each request to the fastest chip your user has, and
tells you where it ran. It's on [npm](https://www.npmjs.com/package/@ogai/router), with a
[README](packages/router/README.md).

## Build the engines yourself

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
```

## Licence

This repo is MIT, and each engine keeps its own licence. Chip makers' NPU SDKs never ship in here. When a chip
needs one, it loads as an optional plugin.
