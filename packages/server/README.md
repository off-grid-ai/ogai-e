# ogai-e

Run chat, pictures, video, speech and voice on your own machine with one command, and point any OpenAI app at it.

```bash
npx ogai-e
```

That's it. It works out which chip you have, downloads the engines built for it, checks every byte against its
SHA-256, and starts a server on `http://127.0.0.1:17878`. You get the fast path on an NVIDIA card (CUDA), a Mac
(Metal) and any other graphics card (Vulkan), and it drops to the processor by itself when there's no card at all.

Your data never leaves the machine, and you never pay per token.

## Ask it anything

One call for every kind of AI:

```bash
curl http://127.0.0.1:17878/v1/run -d '{
  "type": "chat",
  "model": "lfm3",
  "input": { "messages": [{ "role": "user", "content": "Plan a weekend in Lisbon." }] }
}'
```

Change `type` and you get the rest:

| `type` | You send | You get |
|---|---|---|
| `chat` | messages, pictures too with a vision model | the reply, streamed if you set `"stream": true` |
| `embed` | text | vectors for search |
| `rerank` | a query and documents | the documents, best match first |
| `image` | a prompt | a picture |
| `video` | a prompt | a clip |
| `stt` | a recording | the words |
| `tts` | words | a recording |

For a quick call, `input` can just be the text: `{"type":"embed","model":"minilm","input":"a lighthouse"}`.

Name a model you don't have yet and it downloads on first use, so `"model": "lfm3"` just works. Search, re-ranking
and a voice come in the box.

## Keep your OpenAI code

Already talking to OpenAI? Change the base URL and you're done:

```ts
import OpenAI from 'openai';

const ai = new OpenAI({ baseURL: 'http://127.0.0.1:17878/v1', apiKey: 'local' });
const reply = await ai.chat.completions.create({ model: 'lfm3', messages: [{ role: 'user', content: 'hi' }] });
```

`/v1/chat/completions`, `/v1/embeddings`, `/v1/rerank`, `/v1/images/generations`, `/v1/audio/transcriptions`,
`/v1/audio/speech` and `/v1/videos` all run through the same router as `/v1/run`.

## Always know where it ran

Every reply says which engine and chip did the work:

```json
"ran_on": { "runtime": "llama.cpp", "device": "cuda", "backend_reported": "CUDA0", "fallback_from": [] }
```

If the first choice can't take the work, it moves to the next one and tells you why in `fallback_from`. Pin a chip
with `"device": "cuda"` and it runs there or tells you it can't, so nothing quietly lands on the CPU. Voice replies
carry the same facts in `x-ogai-ran-*` headers, and a stream ends with one frame that carries `ran_on`.

## Models

```bash
npx ogai-e models --all          # everything you can pull
npx ogai-e pull Whisper-Base     # get one ahead of time
npx ogai-e pull my-wan --recipe sd-cpp --checkpoint QuantStack/Wan2.2-TI2V-5B-GGUF:Wan2.2-TI2V-5B-Q4_K_S.gguf
```

Any GGUF on Hugging Face works with `--checkpoint org/repo:file.gguf`.

## Options

| Flag | What it does |
|---|---|
| `--port 17878` | the port to listen on |
| `--host 0.0.0.0` | serve your whole network, not just this machine |
| `--api-key <key>` | ask every caller for `Authorization: Bearer <key>` |
| `--home <dir>` | where engines and models live (default `~/.ogai-e`) |
| `--chip cpu` | run on another chip than the fastest one |

## Use it from code

```ts
import { serve } from 'ogai-e';

const ogai = await serve({ port: 17878 });
// ...
await ogai.stop();
```

It needs Node.js 22.15 or newer. Prefer a single file with no Node? Grab the binary for your machine from the
[releases](https://github.com/off-grid-ai/ogai-e/releases).

## What's inside

The same engines behind [Off Grid AI](https://getoffgridai.co): our builds of llama.cpp, stable-diffusion.cpp and
whisper.cpp on one shared core, hosted by [Lemonade](https://github.com/lemonade-sdk/lemonade), and routed by
[`@ogai/router`](../router). The full API is in [docs/API.md](../../docs/API.md).

MIT. Each engine keeps its own licence.
