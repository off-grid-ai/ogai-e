# Many requests at once

Your OGAI-E server can take 64 requests at once, all four kinds mixed, and answer every one. On one RTX PRO 6000,
chat comes back in 2 seconds at p95 even at full load, more than three times faster than without the scheduler.

| 64 at once, mixed | Without the scheduler | With the scheduler and 8 chat slots |
|---|---|---|
| Answered | 256 of 256 | 256 of 256 |
| Throughput | 12.8 a second | 15.6 a second |
| Whole run | 20.0 s | 16.4 s |
| Chat p95 | 6.9 s | 2.0 s |
| Voice p95 | 2.3 s | 1.8 s |
| Embeddings p95 | 0.1 s | 0.6 s |
| Pictures p95 | 10.5 s | 10.6 s |

Chat gets faster because the server opens 8 llama.cpp slots and the scheduler fills them, so 8 chats decode
together instead of one after another. Pictures stay the same, because sd.cpp makes one picture at a time, and
those 64 pictures set how long the whole run takes. Every reply says how long it waited (`queued_ms`) and which
slot ran it.

Same server, same models: lfm3 for chat (64 tokens), minilm for embeddings, sd-turbo for 512x512 pictures in
4 steps, kokoro for voice. Each level sends four requests per caller (at least 16), and every result file is in
[results/](results/), including the runs from before the queue fix.

```bash
node benchmarks/load/many-at-once.mjs --url http://127.0.0.1:17878 --levels 1,8,32,64
node benchmarks/load/many-at-once.mjs --levels 1,8,32,64 --retry 1   # waits Retry-After like a real client
```
