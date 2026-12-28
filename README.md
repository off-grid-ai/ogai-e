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
Everything else is in the [server README](packages/server/README.md).

To build the engines yourself:

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
```

## Licence

This repo is MIT, and each engine keeps its own licence. Chip makers' NPU SDKs never ship in here. When a chip
needs one, it loads as an optional plugin.
