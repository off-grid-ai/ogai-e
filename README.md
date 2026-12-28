# OGAI-E

Run any local AI on any device with one call, and always know where it ran.

You send one request for chat, vision, search, speech, voice, pictures or video. OGAI-E picks the fastest chip
on the device. That might be an NVIDIA card, an Apple GPU, a phone's NPU or the CPU. Every reply tells you where it
ran. If it had to fall back, it tells you what it skipped and why, so nothing runs somewhere slower without you knowing.

It's the only engine we've found that runs all seven kinds of AI on Mac, Windows, Linux, iPhone and Android. See
for yourself in the [benchmarks](benchmarks/README.md). You'll find the matrix against 22 other engines, speed on
real phones and GPUs, and the clips it made.

It powers [Off Grid AI](https://getoffgridai.co), and it's MIT, so it can power your app too.

## One request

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

Every reply comes back with `ran_on` (the engine and chip that did the work) and `fallback_from` (anything it
skipped, and why). The full contract is in [docs/API.md](docs/API.md).

## No reinvention

You get the best open engines, kept up to date. We fork them instead of rewriting them, and each one is a
submodule on our public fork that follows upstream:

| Path | Fork of | What it runs |
|---|---|---|
| `engines/llama.cpp` | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | text, vision, embeddings, reranking: CPU, CUDA, Metal, Vulkan, OpenCL (Adreno), Hexagon NPU |
| `engines/llama.rn` | [mybigday/llama.rn](https://github.com/mybigday/llama.rn) | the same engine inside iPhone and Android apps |
| `engines/lemonade` | [lemonade-sdk/lemonade](https://github.com/lemonade-sdk/lemonade) | the desktop host: llama.cpp, sd.cpp, whisper.cpp, kokoro, residency per type |
| `engines/ort-server` | [lemonade-sdk/ort-server](https://github.com/lemonade-sdk/ort-server) | ONNX Runtime models and Windows NPUs |
| `engines/anemll` | [Anemll/Anemll](https://github.com/Anemll/Anemll) | Apple Neural Engine |
| `engines/nvq2` | ours | NVQ2, our 2-bit expert format, and phone packs |

When we fix something, we send it back upstream so everyone gets it.

## Clone

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
```

## Licence

This repo is MIT, and each engine keeps its own licence. Chip makers' NPU SDKs never ship in here. When a chip
needs one, it loads as an optional plugin.
