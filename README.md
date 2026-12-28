# OGAI-E

One local AI engine for every modality, on every chip, behind one API.

Text, vision, embeddings, reranking, images, video, speech-to-text and text-to-speech all go through one
OpenRouter-style request. The router picks the fastest engine and device that can run it, and every reply says
where it ran. If it fell back, the reply says what it skipped and why. Nothing falls back silently.

OGAI-E powers [Off Grid AI](https://getoffgridai.co) on Mac, Windows, Linux, iPhone and Android.

Proof: [benchmarks](benchmarks/README.md), the coverage matrix against 22 other on-device engines, speed and answer-quality results.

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

Every reply carries `ran_on` (engine and device) and `fallback_from` (each skipped candidate and the reason).
Full contract: [docs/API.md](docs/API.md).

## No reinvention

OGAI-E adopts or forks the best open runtimes. Each engine is a submodule pointing at our public fork, which
tracks upstream:

| Path | Fork of | What it runs |
|---|---|---|
| `engines/llama.cpp` | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | text, vision, embeddings, reranking: CPU, CUDA, Metal, Vulkan, OpenCL (Adreno), Hexagon NPU |
| `engines/llama.rn` | [mybigday/llama.rn](https://github.com/mybigday/llama.rn) | the same engine inside iPhone and Android apps |
| `engines/lemonade` | [lemonade-sdk/lemonade](https://github.com/lemonade-sdk/lemonade) | the desktop host: llama.cpp, sd.cpp, whisper.cpp, kokoro, residency per type |
| `engines/ort-server` | [lemonade-sdk/ort-server](https://github.com/lemonade-sdk/ort-server) | ONNX Runtime models and Windows NPUs |
| `engines/anemll` | [Anemll/Anemll](https://github.com/Anemll/Anemll) | Apple Neural Engine |
| `engines/nvq2` | ours | NVQ2, our 2-bit expert format, and phone packs |

Fixes go upstream as pull requests wherever upstream will take them.

## Clone

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
```

## Licence

MIT for this repo. Each engine keeps its own licence. Vendor NPU SDKs are never included; where a chip needs
one, it loads as an optional binary plugin.
