# The OGAI-E API

One route, `POST /v1/run`, takes every modality. The usual OpenAI routes (`/v1/chat/completions`,
`/v1/embeddings`, `/v1/images`, `/v1/audio/*`, `/v1/videos`) map onto it with `type` set.

## Request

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

| Field | Meaning |
|---|---|
| `type` | `chat`, `embed`, `rerank`, `image`, `video`, `stt`, `tts` |
| `model` | the model id |
| `engine`, `device` | pin the choice. Pinning one turns fallbacks off unless `allow_fallbacks` is true |
| `provider.order` | engines to try first |
| `provider.only`, `provider.ignore` | filter the candidates |
| `provider.sort` | `speed` (measured table), `memory` (smallest file) or `quality` (most bits) |
| `input`, `params` | what the type takes (messages, prompt, audio, text) and its settings |

## Response

Every response says where the work ran:

```json
{
  "ran_on": {
    "runtime": "llama.cpp",
    "device": "Hexagon NPU",
    "fallback_from": []
  }
}
```

- `ran_on.runtime` and `ran_on.device`: the engine and device that produced the output.
- `ran_on.fallback_from`: one `{runtime, device, reason}` for each candidate that was tried first and failed. It's
  empty when the first choice ran.
- Nothing falls back silently. A pinned request that can't run on its pinned device fails with the reason instead
  of quietly running somewhere else.

## How the router picks

1. **Candidates:** every registered engine that takes the request's type and one of the model's file formats, on
   every device the device probe found usable.
2. **Filter:** `engine`, `device`, `provider.only`, `provider.ignore`.
3. **Order:** `provider.order` first, then `sort`. An engine that failed this session goes last.
4. **Run:** try in order. If a step fails before any output and fallbacks are on, move to the next one and record
   why.

Speed ranking comes from published benchmarks and our own gate runs on real chips. Our gate results replace seed
rows as they land.

## Errors

| Status | Code | When |
|---|---|---|
| 409 | `model_not_installed` | no model of that type is installed; the body names `suggested_model` to download |
| 500 | `model_load_error` | the engine could not load the model on the chosen device; the message says why |
