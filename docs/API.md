# The OGAI-E API

One call gives your app any kind of AI, on the fastest chip your user has.

You send everything to `POST /v1/run`. If your code already talks to OpenAI, keep it: `/v1/chat/completions`,
`/v1/embeddings`, `/v1/images`, `/v1/audio/*` and `/v1/videos` all work, and they run through the same router.

## What you send

```json
{
  "type": "chat",
  "model": "lfm3",
  "engine": "llama.cpp",
  "device": "auto",
  "provider": {
    "order": ["mlx", "llama.cpp"],
    "only": [],
    "ignore": [],
    "allow_fallbacks": true,
    "sort": "speed"
  },
  "input": { "messages": [{ "role": "user", "content": "hi" }] },
  "params": { "max_tokens": 64 },
  "stream": true
}
```

| Field                              | What it does for you                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`                             | the kind of AI you want: `chat`, `embed`, `rerank`, `label`, `ocr`, `image`, `video`, `stt` or `tts`                                                                                     |
| `model`                            | the model you want to run                                                                                                                                                |
| `engine`, `device`                 | pin it to one engine or chip. If you pin, it won't fall back unless you set `allow_fallbacks`                                                                            |
| `provider.order`                   | the engines you'd like it to try first                                                                                                                                   |
| `provider.only`, `provider.ignore` | the engines it may or may not use                                                                                                                                        |
| `provider.sort`                    | what you care about most: `speed` (fastest single answer), `throughput` (most answers a second when many run at once), `memory` (smallest file) or `quality` (most bits) |
| `input`, `params`                  | what the model needs (messages, a prompt, audio or text) and its settings                                                                                                |

## What you get back

Every reply tells you where the work ran:

```json
{
  "ran_on": {
    "runtime": "llama.cpp",
    "device": "Hexagon NPU",
    "fallback_from": []
  }
}
```

- `ran_on.runtime` and `ran_on.device` name the engine and chip that made your answer.
- `ran_on.fallback_from` lists anything it tried first that didn't work, each with `{runtime, device, reason}`.
  It's empty when the first choice ran.
- Nothing falls back without telling you. If you pin a chip and it can't run there, you get an error with the
  reason, so it never runs somewhere else behind your back.

## How it picks

1. It finds every engine that can run your type and model on a chip your device has.
2. It drops the ones you ruled out with `engine`, `device`, `provider.only` or `provider.ignore`.
3. It tries your `provider.order` first, then sorts the rest by what you asked for. An engine that already failed
   this session goes last. With no `sort`, a quiet machine sorts for speed and a busy one (4 or more requests in
   flight) sorts for throughput, so a team's or an agent swarm's requests go to vLLM's batching on NVIDIA and AMD
   GPUs, and one person's chat stays on llama.cpp.
4. It runs the first one. If that fails before it writes anything and fallbacks are on, it moves to the next one
   and writes down why.

The speed ranking comes from published benchmarks and our own runs on real chips, and our runs win when they
disagree.

## Many requests at once

Send as many requests as you like at the same time. Each one runs on the fastest chip with a free slot, and the
reply tells you how long it waited:

```json
{
  "ran_on": {
    "runtime": "llama.cpp",
    "device": "cpu",
    "queued_ms": 40,
    "slot": 2,
    "fallback_from": [
      { "runtime": "llama.cpp", "device": "cuda", "reason": "llama.cpp on cuda was busy (8/8 running, 3 waiting)" }
    ]
  }
}
```

- `ran_on.queued_ms` is how long your request waited for a slot, and `ran_on.slot` is the one it ran in. The same
  values come back in the `x-ogai-queued-ms` and `x-ogai-slot` headers.
- If the fastest chip is busy, your request moves to the next one and `fallback_from` says so. Pin `device`, or
  set `provider.allow_fallbacks: false`, and it waits for that chip instead.
- Chat goes ahead of batch work, and every caller gets a fair share, so one busy script can't lock out your app.
- Pictures, chat and speech run side by side on different chips, and one model's requests spread over every GPU
  you have.

## Labels

A small model looks at something and says what it is. Any chat model on llama.cpp can pick one of your answers:

```ts
const { items } = await ogai.label('Which button opens the account?', ['Sign in', 'Print'], {
  model: 'my-model',
  text: 'A login page with two buttons.'
});
// [{ label: 'Sign in', score: 0.94, index: 0 }, { label: 'Print', score: 0.06, index: 1 }]
```

- Over HTTP it is `{"type": "label", "input": {"text", "question", "labels"}}`. `text` may be left out.
- Send 2 to 10 `labels`. The scores add up to 1, the best comes first, and `index` is its place in your list.
- The model writes one letter, so an answer takes one token however long your labels are.
- Pick a chat model of 4B or more. On 13 short messages, Qwen3 4B put 10 in the right place and LFM3 1.7B put 6.
- Kev models answer the same call, from any number of labels. They need a checkpoint and its base model, two folders on
  the server's disk: `ogai.pull('kev', { recipe: 'kev', checkpoints: { main, base } })`. Their Python comes with the
  NVIDIA engine packs, and a Mac fetches it once with that `pull`, whose `onProgress` tells how far it is.

## Who speaks when

`label` also tells the people in a recording apart:

```ts
const audio = await fs.openAsBlob('meeting.wav');
const { items, voices } = await ogai.run({ type: 'label', model: 'speakers', input: { audio } }, { timeoutMs: 0 });
// items: [{ label: 'S1', start: 0.03, end: 9.8 }, { label: 'S2', start: 10.1, end: 14.6 }]
```

- `audio` is any sound or video file, as a `Blob` or as base64. A 16 kHz mono WAV is read as it is; any other goes
  through ffmpeg.
- `voices` has 256 numbers for how each person sounds. Keep them to know someone again in another recording: two of the
  same person are alike by cosine.
- It runs on the processor, one recording at a time, for up to 30 minutes. An hour of sound takes a few of them.

## Reading pages

Send a scan, a photo or a screenshot, and get its words with where each stands:

```ts
const { text, pages } = await ogai.ocr({ image: 'data:image/png;base64,...' });
// pages[0].blocks: [{ text: 'Total: $1,284.50', confidence: 0.98, bounds: { x: 30, y: 154, width: 230, height: 24 } }]
```

- Over HTTP it is `{"type": "ocr", "input": {"image"}}`, with a PNG or JPEG as a `data:` address or as base64.
- Without a `model` the best reader here is used. On a Mac that is Apple's Vision. Elsewhere it is `pp-ocr-v4`, which comes
  in the box and reads English and Chinese. `model` in the reply says which one it was.
- `"detail": "words"` asks for a box around each word. On Windows, Windows' own reader gives them. Others give lines.
- A Mac also reads PDFs: send `pdf` as base64 and the `pages` to read. Elsewhere, send each scanned page as a picture.
- For another language, add a PaddleOCR text recognition model: its `.onnx` file with `dict.txt` beside it, which has one
  character on each line. Pull it with `"recipe": "onnxruntime"`, `"labels": ["ocr"]` and the file as `"checkpoint"`.

## Listening for a word

`embed` also takes sound. `openwakeword` ships with OGAI-E and gives 96 numbers for each 80 ms, once 0.76 s was heard.
A small classifier of your own can tell a word by them:

```ts
const { vectors } = await ogai.run({ type: 'embed', model: 'openwakeword', input: { audio, stream: 'mic' } });
```

- `audio` is a sound file as base64. A 16 kHz mono WAV is read as it is; any other goes through ffmpeg.
- `stream` names a sound that goes on: send a microphone a piece at a time, and each request carries on from the last one
  under that name. Without it, a request stands alone.
- It runs on the processor, on one thread, so a computer can listen all day.

## Correcting grammar

A small T5 model that writes a sentence again, corrected, answers `chat`. Pull its encoder with the label `rewrite`:

```ts
await ogai.pull('grammar', {
  recipe: 'onnxruntime',
  labels: ['rewrite'],
  checkpoint: '/models/grammar/encoder_model_quantized.onnx'
});
const { text } = await ogai.chat('She go to school every day.', { model: 'grammar' });
```

- The folder needs `init_decoder_model_quantized.onnx` and `tokenizer.json` beside it, as in
  `visheratin/t5-efficient-mini-grammar-correction`.
- It writes the last message again and reads no others. Send one sentence at a time, up to 128 tokens.
- It answers in one piece, on the processor. A chat that names no model never goes to it.

## Pictures

```ts
const { image, ran_on } = await ogai.run(
  { type: 'image', model: 'my-model', input: { prompt: 'a lighthouse at dusk', seed: 42 } },
  { onProgress: ({ phase, step, total, preview }) => show(phase, step, total, preview) }
);
```

Only `prompt` is needed. Leave a setting out and the model draws with the ones it draws best with, and the reply says
which: `size`, `steps`, `guidance` and each picture's `seed`.

- `input_references` takes pictures to work from. FLUX klein and Qwen-Image read up to 4. Other models start from one,
  and `strength` (0 to 1) is how far they may move away from it.
- `loras` is `[{"path": "/models/ink.safetensors", "weight": 0.8}]`. `n` makes up to 8 pictures, each from the next seed.
- A model made of several files names them when you add it: `"checkpoints": {"main", "text_encoder", "vae", "vision",
  "tiny_decoder"}`. `"fast_decoder": true` finishes with the tiny decoder: faster, softer.
- When the graphics card has no room for the whole model, its parts move in and out as they are needed. `"save_memory":
  true` always does that.
- A picture that fails or comes out blank is made again on the next chip, unless you named one.
- Over HTTP, `"stream": true` sends `{"progress": {...}}` events, then the reply. Hang up and the picture stops.

## Your own models

| Call                                                                                                        | What it does                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/models/pull` `{"model": "my-model", "recipe": "llamacpp", "checkpoint": "/models/my-model.gguf"}` | adds a file you already have, or one on Hugging Face as `org/repo:file.gguf`. Leave out `recipe` and `checkpoint` to download a catalog model by name |
| `POST /v1/models/load` `{"model": "my-model", "context": 16384, "kv_cache": "q8_0"}`                        | loads it now, set up your way, keeps those settings, and tells you where it landed                                                                    |
| `GET /v1/models/loaded`                                                                                     | the models in memory now: the chip each is on, its context, and why any better chip was passed over                                                   |
| `POST /v1/models/prepare` `{"model": "my-model", "context": 16384}` | does ahead of time what its first load would wait for, and answers at once. Today that is compiling it for an Intel NPU. Nothing is loaded |
| `POST /v1/models/copy` `{"model": "my-model"}` | says which copy `/v1/run` would use of a chat model that is here as a GGUF and as an MLX folder. Add `"time": true` to have a pair nobody timed yet timed in the background. `gguf` and `mlx` in the reply name the pair |
| `POST /v1/models/unload` `{"model": "my-model"}`                                                            | gives its memory back. Leave out `model` to free every model. It loads again on the next request                                                      |

- Name no `device` and a llama.cpp model goes on the best chip that can hold it. If that one runs out of memory or
  can't run it, the next is tried, down to the CPU, and `fallback_from` gives each reason. Name a `device` and only that
  one is used, unless you add `"allow_fallbacks": true`.
- Hang up while a model loads and no other chip is tried, and its memory is given back.
- `"keep_loaded": true` holds a model in memory when others need room.
- For llama.cpp models you can also set `parallel`, `shared_context`, `kv_cache`, `flash_attention`, `gpu_layers`,
  `threads`, `batch`, `micro_batch`, `image_min_tokens`, `prompt_cache_mib`, `checkpoint_step` and `speculative`.
  Leave one out and it is set for this model and computer.
- `"parallel": "auto"` runs as many chats at once as the free memory holds, sharing one context that is never smaller
  than `context`; `{"up_to": 4}` does the same with your own limit. The reply gives `parallel`, and `parallel_max`, the
  most it could be.
- `gpu_layers` is one number, or one for each chip: `{"cuda": 99, "vulkan": 20}`. `flash_attention` is `true`, `false` or
  `"auto"`.
- `speculative` with a second model works for a model you added from your own files. For one downloaded from Hugging
  Face, name both when you add it: `"checkpoints": {"main": "...", "draft": "..."}`.
- Add `"stream": true` to `pull` or `load` and it answers with events: what it is doing now, then the result.
- `GET /v1/events` stays open and tells you when a model's engine stops on its own, with the reason. The model loads
  again on its next request.
- `POST /completion` and `POST /apply-template` are llama-server's own calls, for a loaded llama.cpp model named in
  `model`: a prompt you wrote yourself, and the prompt its chat template makes. So are `POST /v1/completions`,
  `/infill`, `/tokenize` and `/detokenize`, and `GET /props`, `/slots`, `/metrics`, `/lora-adapters` and `/ran_on` with
  `?model=`.
- `POST /v1/messages`, `/v1/messages/count_tokens` and `/v1/responses` take Anthropic's and OpenAI's other request
  shapes, for a loaded llama.cpp model too, and `/input_tokens` after `/v1/responses` or `/v1/chat/completions` counts
  a request's tokens. Replies name the model as you did.

## Errors

| Status | Code                  | What it means for you                                                                                                                                                                     |
| ------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 409    | `model_not_installed` | you don't have a model of that type yet. The reply names one to download in `suggested_model`                                                                                             |
| 500    | `model_load_error`    | the engine couldn't load the model on that chip. The message says why, and `error.cause` is the same as a code: `model_corrupt`, `out_of_memory`, `engine_outdated`, `gpu_unsupported`... `error.facts` has what the engine named, such as the kind of model it does not know |
| 422 | `not_enough_memory` | that picture model needs more memory than this computer can spare. `"allow_low_memory": true` tries anyway |
| 502 | `blank_picture` | every chip tried drew one flat colour. `fallback_from` lists them |
| 502 | `out_of_memory` | no chip had room to draw the picture |
| 429    | `queue-full`          | that engine's queue is full. Wait the seconds in `Retry-After` and send it again                                                                                                          |
| 503    | `server-busy`         | the whole server is full, or it's shutting down (`draining`). Wait the seconds in `Retry-After`                                                                                           |
| 503    | `wait-expired`        | your request waited longer than the most you allowed for a slot                                                                                                                           |
| 503    | `too-big`             | that model is bigger than any chip's memory here                                                                                                                                          |
