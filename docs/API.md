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

| Field | What it does for you |
|---|---|
| `type` | the kind of AI you want: `chat`, `embed`, `rerank`, `image`, `video`, `stt` or `tts` |
| `model` | the model you want to run |
| `engine`, `device` | pin it to one engine or chip. If you pin, it won't fall back unless you set `allow_fallbacks` |
| `provider.order` | the engines you'd like it to try first |
| `provider.only`, `provider.ignore` | the engines it may or may not use |
| `provider.sort` | what you care about most: `speed`, `memory` (smallest file) or `quality` (most bits) |
| `input`, `params` | what the model needs (messages, a prompt, audio or text) and its settings |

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
   this session goes last.
4. It runs the first one. If that fails before it writes anything and fallbacks are on, it moves to the next one
   and writes down why.

The speed ranking comes from published benchmarks and our own runs on real chips, and our runs win when they
disagree.

## Errors

| Status | Code | What it means for you |
|---|---|---|
| 409 | `model_not_installed` | you don't have a model of that type yet. The reply names one to download in `suggested_model` |
| 500 | `model_load_error` | the engine couldn't load the model on that chip. The message says why |
