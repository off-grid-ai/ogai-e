# Benchmarks

Give your users every kind of AI on every device they own, at full speed.

OGAI-E runs chat, vision, search, voice, speech, pictures and video on Mac, Windows, Linux, iPhone and Android.
We put it next to 22 other on-device engines, and it's the only one that does all of it.

On a Galaxy S25 Ultra it reads prompts over ten times faster than the phone's CPU, and it beats Qualcomm's own
runtime on Qualcomm's own chip. On a desktop NVIDIA card it writes hundreds of tokens a second and makes a video
in seconds.

Every number below comes from the files in [`data/`](data/), so you can check any of it.

## Every kind of AI, everywhere

![Coverage matrix: 23 engines by AI type, platform, GPU and AI chip, OGAI-E first](charts/coverage-matrix.svg)

![Breadth: AI types against platforms, one dot per engine](charts/breadth-scatter.svg)

| Engine | AI types (of 7) | Platforms (of 5) | GPUs (of 6) | AI chips (of 6) | Total (of 24) |
|---|---:|---:|---:|---:|---:|
| **OGAI-E** | **7** | **5** | **5.5** | **2.5** | **20** |
| MNN | 5 | 5 | 4 | 3 | 17 |
| LiteRT-LM | 4 | 5 | 3 | 4.5 | 16.5 |
| llama.cpp | 4 | 5 | 5 | 2 | 16 |
| ExecuTorch | 4 | 5 | 2.5 | 4 | 15.5 |
| KoboldCpp | 7 | 3.5 | 4 | 0 | 14.5 |
| MLC / WebLLM | 3 | 5 | 6 | 0 | 14 |
| RunAnywhere | 6 | 5 | 1.5 | 1.5 | 14 |
| Lemonade | 6 | 3 | 3.5 | 1 | 13.5 |
| LocalAI | 7 | 2.5 | 4 | 0 | 13.5 |
| Foundry Local | 3 | 3 | 4.5 | 2 | 12.5 |
| OpenVINO | 7 | 3 | 1 | 1 | 12 |
| Ollama | 5 | 3 | 3.5 | 0 | 11.5 |
| Qualcomm AI Hub | 6 | 3 | 1 | 1 | 11 |
| NVIDIA stack | 7 | 2 | 1 | 0 | 10 |
| llamafile | 3 | 3 | 3.5 | 0 | 9.5 |
| LM Studio | 3 | 3.5 | 3 | 0 | 9.5 |
| Cactus | 3.5 | 5 | 0.5 | 0 | 9 |
| Jan | 1 | 3 | 4 | 0 | 8 |
| MLX | 3.5 | 3 | 1.5 | 0 | 8 |
| GenieX (Qualcomm) | 2.5 | 3 | 1 | 1 | 7.5 |
| ONNX Runtime GenAI | 3.5 | 4 | 0 | 0 | 7.5 |
| Foundation Models | 2 | 2 | 0 | 0 | 4 |

A full point for each thing an engine runs, half a point for partial support. OGAI-E only gets the point after it
gives a right answer on that chip in our own runs. Every cell's source is in [`data/coverage.csv`](data/coverage.csv).

## Phones: the NPU flies

![Snapdragon phones: Hexagon NPU vs Adreno GPU vs Qualcomm Genie vs CPU](charts/snapdragon-speed.svg)

| Model and phone | Chip | Read tok/s | Write tok/s | vs CPU (read / write) | Answer |
|---|---|---:|---:|---:|---|
| Llama 3.2 1B Q4_0, Galaxy S24 Ultra (8 Gen 3, Hexagon v75) | CPU, 4 threads | 277 | 54.0 | 1x / 1x | right |
| | **Hexagon NPU** | **4,276** | **70.1** | **15.4x / 1.30x** | matches on one prompt, drifts on a second after ~30 tokens |
| | Adreno 750 GPU | 588 | 26.2 | 2.1x / 0.49x | right |
| Llama 3.2 1B Q4_0, Galaxy S25 Ultra (8 Elite, Hexagon v79) | CPU, 4 threads | 418 | 71.9 | 1x / 1x | right |
| | **Hexagon NPU** | **6,042** | **81.3** | **14.5x / 1.13x** | matches CPU |
| Qwen3 0.6B Q4_0, Galaxy S25 Ultra | CPU, 4 threads | 439 | 99.7 | 1x / 1x | right |
| | **Hexagon NPU, OGAI-E** | **6,271** | **140.4** | **14.3x / 1.41x** | matches CPU |
| | Hexagon NPU, Qualcomm Genie (w4a16) | 4,545 | 108.8 | 10.4x / 1.09x | right |
| Qwen3.5 0.8B Q4_K_M, Galaxy S24 Ultra | CPU, 4 threads | 245 | 53.7 | 1x / 1x | right |
| | Adreno 750 GPU | 522 | 37.4 | 2.1x / 0.70x | right |
| Qwen3.5 2B Q4_K_M, Galaxy S24 Ultra | CPU, 4 threads | 88 | 21.1 | 1x / 1x | right |
| | Adreno 750 GPU | 269 | 19.0 | 3.0x / 0.90x | right |

On the same phone and the same model, our NPU route reads about 1.4 times faster than Qualcomm's Genie and writes
about 1.3 times faster.

## Same answers, just faster

Your users get the NPU's speed and the same great answers. Perplexity on the same text stays within a hair of the
CPU (lower is better):

| Phone | Chip | Hexagon | CPU perplexity | NPU perplexity |
|---|---|---|---:|---:|
| Galaxy S24 Ultra | SM8650 (8 Gen 3) | v75 | 4.023 | 4.056 |
| Galaxy S25 Ultra | SM8750 (8 Elite) | v79 | 4.023 | 4.155 |
| Galaxy S26 | SM8850 (8 Elite Gen 5) | v81 | 4.023 | 4.076 |

## In the app, on real phones

This is the Off Grid AI app on real phones, which is exactly what your users get. Ask it something long and the
answer starts in under a second.

| Phone | NPU | CPU | GPU | Result |
|---|---:|---:|---:|---|
| Galaxy S25 Ultra (Hexagon v79), story, 2 runs | **64.3 tok/s** | 54.9 | 53.0 | NPU fastest; long-prompt first word 0.67 s vs CPU 6.6-8.7 s; answers match |
| Galaxy S24 (Hexagon v75), story, 2 runs | **48.0 tok/s** | 39.5 / 39.9 | 34.3 | NPU fastest; long-prompt first word 0.98 s vs CPU 7.1-8.0 s; answers match |
| Galaxy S25 Ultra, "Measure and apply" | 91.9 | 77.0 | 48.0 | the app picks the NPU for text by itself |
| Galaxy S24, "Measure and apply" | 76.2 | 59.6 | 41.5 | the app picks the NPU for text by itself |
| Galaxy S23 (Adreno 740) | not offered | 33.1 / 33.4 | 28.8 | GPU loses, so the app keeps the CPU |
| Pixel 8 Pro to Pixel 11, Exynos, Dimensity 6300 | not offered | 11-43 | not offered | CPU only, right answers |

## Desktop: done in seconds

On a Linux workstation with an NVIDIA RTX PRO 6000:

| Job | Model | Settings | Result |
|---|---|---|---:|
| Chat | Qwen3-4B-Instruct-2507 Q4_K_M | llama-server, all layers on GPU, 64 tokens | **340.1 tok/s** (earlier warm runs 308.2, 334.4) |
| Video | Wan 2.2 TI2V 5B Turbo Q4_K_S | 832x480, 49 frames, 4 steps | **13.3 s** for the whole run, model load included |
| Picture | FLUX.2 Klein 4B Q8_0 | 1024x1024, 4 steps | **3.2 s** warm |

The same engine pack runs all three video models on Windows with an NVIDIA card too.

## Head to head on Linux

![Chat on one RTX PRO 6000 Max-Q: OGAI-E vs vLLM vs llama.cpp](charts/head-to-head-linux.svg)

The card here is an RTX PRO 6000 Blackwell **Max-Q** (300 W, 1,792 GB/s). Rows marked "this box" were measured on it,
on 28 Dec 2026. The other rows are the rivals' own published numbers, with the GPU difference spelled out. Every
row and its source is in [`data/head-to-head-linux.csv`](data/head-to-head-linux.csv).

| Job | Model | OGAI-E | Best rival | Where | Verdict |
|---|---|---:|---:|---|---|
| Chat, one user, writing | Qwen3-4B (Q4_K_M ours) | **340 tok/s** | 232 tok/s llama.cpp Q8_0, 205 vLLM FP8, 144 vLLM BF16 | this box | **We win**. Part of it is the quant: Q4_K_M reads fewer bytes per token than Q8_0 or FP8 |
| Chat, 64 users at once | Qwen3-4B FP8 | 8,217 tok/s through the vLLM route | 8,217 vLLM FP8; 1,932 llama.cpp Q8_0 | this box | **Par with vLLM**: four or more users go to the vLLM route, from 0.1.1. On 0.1.0 the chat path is llama.cpp with 8 slots, which gets about a quarter of vLLM here |
| Chat, 2,000-token prompt, 256 written | Qwen3-4B Q4_K_M | **273 tok/s**, first token 155 ms (main); 164 tok/s on 0.1.0 | | this box | **Fixed on main**. 0.1.0 starts chat with a fixed 262,144-token context in 8 separate slots (about 38 GB of KV), which slows writing by 40 %. Main sizes the slots from free memory |
| llama-bench pp512 / tg128 | Llama 2 7B Q4_0 | **13,764 / 304 tok/s** | 12,232 / 270 tok/s (llama.cpp, same Max-Q card, published) | same GPU model | **We win** by about 12.5 % on both, and our writing also passes the 600 W PRO 6000 (281) and the RTX 5090 (300) |
| LocalScore suite (9 tests, batch 1) | Llama 3.1 8B Q4_K_M | **score 2,200**: 7,232 prompt / 214 write tok/s, 145 ms first token | score 1,039: 5,544 / 46.2 tok/s, 228 ms (llamafile, the same Max-Q card, LocalScore board) | same GPU model | **We win**, at twice the score. Ours goes through our API, HTTP included |
| Max load, 1000 in / 1000 out | Qwen3 30B A3B FP4 | **8,427 tok/s** through the vLLM route, 1,000 requests at once, every one answered | TensorRT-LLM 1.3.0 on this box: 8,659 tok/s as a server with the same client, 9,478 in its own offline batch test against 9,323 for vLLM (9,938 published for the Server Edition) | this box | **Measured, not adopted**. TensorRT-LLM serves 3% more tokens, but its slowest 1% wait 74 s for a first word against our 20 s |
| Picture, 1024 px, 4 steps | FLUX.2 Klein 4B (the catalog's BF16 files) | **1.16 s** as shipped; **0.95 s** with sage attention and the taef2 decoder | 1.2 s Black Forest Labs on an RTX 5090; 1.30 s diffusers BF16 on an RTX 4090 | other GPUs | **We win**, on a 300 W card against a 575 W one. The earlier 3.2 s was a Q8_0 gate run with load time; warm through the API it is 1.16 s. Sage and taef2 are in lemonade 340547d and ship with the next pack |
| Video, 832x480, 49 frames | Wan 2.2 TI2V 5B Turbo | **13.3 s** with load | none published for this GPU yet | | no rival number yet |
| Speech to text, 72 s clip | whisper large-v3-turbo | **180x real time**, every word heard | 21 ms per 30 s window to encode, whisper.cpp with flash attention on an RTX 5090 (same bandwidth) | other GPU | **Fixed, then measured**. Lemonade asked whisper for no timestamps, which made it skip the speech at each 30 s edge (0 of 3 runs right). Fixed in lemonade 7c01c7f: 3 of 3 right. The rival number is the encoder alone, so it is no race |
| Text to speech, about 80 s of audio | Kokoro-82M | **111x real time** with Kokoros on CUDA; 37x as shipped | 35-100x real time, Kokoro-FastAPI on an RTX 4060 Ti | other GPU | **We win** once the next CUDA pack ships. Our llama.cpp Kokoro ran at 37x; Kokoro's own ONNX on ONNX Runtime's CUDA runs at 117x, so we adopted it through Kokoros (lemonade b768c93, ogai-e c1453a2). Whisper hears both the same (word error 0.04) |

![Pictures, voice and llama.cpp on one RTX PRO 6000 Max-Q](charts/head-to-head-linux-media.svg)

Here's where we stand:

- **We win one user.** On one chat, OGAI-E writes faster than vLLM and the desktop llama.cpp build on the same
  card.
- **We win llama.cpp's own scoreboard and LocalScore.** The pack's llama.cpp beats the published Max-Q row by about
  12.5 %, and through our API LocalScore's nine tests score 2,200 against the board's 1,039.
- **We win pictures and voice, once the next CUDA pack ships.** A FLUX.2 Klein picture takes 0.95 s against Black
  Forest Labs' 1.2 s on an RTX 5090. Kokoro speaks at 111x real time on Kokoros, against 37x on our llama.cpp path.
- **Every loss we found had a cause we fixed.** Chat's 262k context (main), whisper's missing timestamps (lemonade
  7c01c7f), the picture settings (lemonade 340547d) and the voice engine (lemonade b768c93). Each fix was measured
  before and after through the API, and the raw logs are in [`data/h2h/`](data/h2h/).
- **We tie many users with the vLLM route.** From 0.1.1, OGAI-E hands four or more users to vLLM, so it matches
  vLLM on a busy server. On 0.1.0 a busy server is llama.cpp-bound and gets about a quarter of vLLM at 64 users.
- **We tried NVIDIA's own engine and kept vLLM.** We ran TensorRT-LLM on the same card and the same 30B model.
  It served 3% more words, but its slowest replies waited four times as long. It also needs a 54 GB download.
  vLLM sets itself up for you, so a busy server gets vLLM.
- **Ollama and LM Studio run llama.cpp underneath.** So llama.cpp's own published CUDA numbers stand in for them,
  and neither publishes speed numbers of its own.
- **The Max-Q card reads prompts slower.** On the same chip, the full 600 W PRO 6000 reads prompts about a third
  faster: 16,619 against 12,232 tok/s in llama.cpp's scoreboard. Writing barely changes (281 against 270), because
  writing is limited by memory bandwidth and both cards have the same 1,792 GB/s.
- **Rows from other GPUs are scaled by memory bandwidth only.** Those rows are marked as estimates.
- **No MLPerf round has this card.** Every RTX PRO 6000 entry is a multi-GPU Server Edition system, so the CSV
  keeps the closest single-GPU row (vLLM, Llama 3.1 8B FP8 on an H100) only as a scaled estimate.

### Many users at once

Every one of 848 chats got an answer, at up to 64 people at once, with no timeouts and no errors. When the
model's slots are full, the scheduler queues the extra requests, and each reply says how long it waited.

| People at once | Answers per second | Words written (tok/s) | p50 | p95 | Errors |
|---:|---:|---:|---:|---:|---:|
| 1 | 3.5 | 453 | 0.28 s | 0.33 s | 0 |
| 8 | 11.3 | 1,440 | 0.70 s | 0.75 s | 0 |
| 32 | 11.2 | 1,438 | 2.8 s | 2.9 s | 0 |
| 64 | 11.4 | 1,463 | 5.6 s | 5.8 s | 0 |

LFM3-1.7B Q4_K_M on this box, 128 tokens per answer, through `/v1/chat/completions`. Above eight people the
speed stays the same and the wait grows, because the chat model runs with eight slots. The router allows 32 on a
96 GB card, so raising the slot count is how to get more throughput from this engine.

Ollama and LM Studio don't publish many-user numbers of their own, so these are the closest published results:

- **Ollama times out under load at its default settings.** On an H100 with Qwen3-4B and its default four slots,
  a peer-reviewed study had 39% of requests time out at 100 people, with p95 over two minutes at 50.
- **Ollama on this same card** peaked at 484 tok/s with an 8B model, and broke down at 128 people.
- **LM Studio's highest published run is four requests at once** (236 tok/s, Gemma 12B on an RTX PRO 4500).
- **llama.cpp, the engine under both,** wrote 369 tok/s for 32 people with a 27B model on an RTX 5090.

These rivals ran different models and GPUs, so read them as a guide, not a race. Every row, with its settings,
GPU and link, is in [`data/serving-vs-rivals.csv`](data/serving-vs-rivals.csv).

## Head to head on Android

OGAI-E against Google's LiteRT-LM, Qualcomm Genie, MLC LLM, MNN, mllm and stock llama.cpp, on the same phones or the
same chips, with the same models. Rival numbers are the vendor's own published figures with their link, or our Test
Lab runs of the rival's own runtime or app. Our runs use the published lengths: a 256-token prompt and a 256-token
reply, plus a 1,024-token prompt where Google publishes one. Each is the mean of 2 runs of 3 repeats, and every leg
answered "Paris" to the capital question. Every row's source, lengths and log are in
[`data/head-to-head-android.csv`](data/head-to-head-android.csv).

| Phone and model | Engine | Read tok/s | Write tok/s | Source |
|---|---|---:|---:|---|
| Galaxy S25 Ultra, Qwen3 0.6B (256 / 256) | **OGAI-E, Hexagon NPU (Q4_0)** | **6,354** | **131.2** | our run |
| | OGAI-E, CPU (Q4_0) | 600 | 93.6 | our run |
| | Qualcomm Genie, Hexagon NPU (w4a16) | | 125.0 | [Qualcomm's model card](https://huggingface.co/qualcomm/Qwen3-0.6B) |
| | Google LiteRT-LM, GPU (int8, S25 Edge, same chip) | 646 | 25.3 | [Google's model card](https://huggingface.co/litert-community/Qwen3-0.6B) |
| | Google LiteRT-LM, CPU (int8, S25 Edge) | 212 | 13.0 | Google's model card |
| Galaxy S25 Ultra, Gemma 3 1B (1,024-token prompt) | **OGAI-E, Hexagon NPU (Q4_0)** | **7,071** | 82.5 | our run |
| | Google LiteRT-LM, Hexagon NPU (a16w4) | 5,836 | **85** | [Google's model card](https://huggingface.co/litert-community/Gemma3-1B-IT) |
| Galaxy S24 Ultra, Gemma 3 1B (256 / 256) | **OGAI-E, Hexagon NPU (Q4_0)** | **5,225** | **64.3** | our run |
| | OGAI-E, CPU (Q4_0) | 298 | 54.2 | our run |
| | Google LiteRT-LM, GPU (int4 QAT) | 2,531 | 49 | Google's model card (lengths not given) |
| | Google LiteRT-LM, CPU (int4 QAT) | 379 | 55 | Google's model card (lengths not given) |
| Pixel 10 Pro (Tensor G5), Gemma 3 1B (256 / 256) | **OGAI-E, CPU (Q4_0)** | 390 | **38.7** | our run |
| | Google AI Edge Gallery, Tensor TPU | **469** | 17.4 | our run of Google's app, its Benchmark screen |
| | Google LiteRT-LM 0.21, GPU / CPU | | 16.8 / 22.8 | our run of Google's runtime, same phone |
| Galaxy Tab S10+ (Dimensity 9300+), Qwen3 0.6B (128 / 128) | **OGAI-E, CPU (Q4_0)** | **508** | **86.3** | our run |
| | Google LiteRT-LM 0.21, GPU / CPU | 324 / 196 | 35.0 / 63.0 | our run of Google's runtime, same tablet, same run |
| | OGAI-E, MediaTek NPU (a16w8, int16 embeddings, 1,280-token cache) | 322 | 38.1 | our run, same tablet (Qwen3 0.6B; Google's MediaTek NPU row below is Gemma 3 1B) |
| Galaxy Tab S10+ (Dimensity 9300+), Gemma 3 1B (128 / 128) | **OGAI-E, CPU (Q4_0)** | 298 | **53.6** | our run |
| | Google LiteRT-LM 0.21, MediaTek NPU (Google's MT6989 build) | **334** | 40.2 | our run of Google's runtime and model, same tablet, same run |
| | OGAI-E Gemma 3 1B (Google's QAT int4 weights, our MT6989 pipeline), MediaTek NPU | 324 | 38.7 | our run, same tablet; Google's build in that run: 346 / 37.6 |
| | Google LiteRT-LM 0.21, GPU / CPU | 108 / 100 | 19.5 / 35.4 | our run of Google's runtime, same tablet, same run |
| vivo X300 Pro (Dimensity 9500, a newer chip), Qwen3 0.6B | Google LiteRT-LM, MediaTek NPU | **1,472** | 36 | Google's model card |
| Pixel 9 Pro (Tensor G4), Gemma 3 1B | **OGAI-E, CPU (Q4_0)** | 246 | **35.5** | our run (128 / 128) |
| | Google LiteRT-LM 0.21, GPU / CPU | | 25.6 / 19.3 | our run of Google's runtime, same phone |
| Galaxy S24 (Exynos 2400), Gemma 3 1B | **OGAI-E, CPU (Q4_0)** | 239 | **43.1** | our run (128 / 128) |
| | Google LiteRT-LM 0.21, GPU / CPU | | 31.7 / 30.6 | our run of Google's runtime, same phone |

Here's where we stand:

- **On Snapdragon, OGAI-E's NPU route beats every published rival.** On the S25 Ultra it reads Qwen3 0.6B about
  10 times faster than Google's LiteRT-LM and writes 5 times faster. It also writes 5% faster than Qualcomm's own
  published Genie number.
- **Against Google's own NPU build, we read faster and write the same.** On Gemma 3 1B with a 1,024-token prompt on
  the S25 Ultra, OGAI-E reads 7,071 tok/s against Google's 5,836, 1.21 times faster. It writes 82.5 against 85, within
  3%.
- **OGAI-E writes fastest on every Pixel, Exynos and Dimensity phone.** Its CPU route writes 35 to 86 tok/s. Google's
  LiteRT-LM writes 17 to 32 on the same Pixel and Exynos phones, 40 on the Tab S10+'s own MediaTek NPU, and 36 on
  the newer Dimensity 9500's NPU.
- **Two places a rival reads faster.** On the Pixel 10 Pro, Google's Tensor TPU reads 469 tok/s against our CPU's
  390, but writes at less than half our speed. On the Dimensity 9500, Google's MediaTek NPU reads 1,472 against our
  CPU's 474 on the older 9300+. On the Tab S10+ itself, Google's own MediaTek NPU build of Gemma 3 1B reads 334
  against our CPU's 298, and writes 40 against our 54, at the same 128 / 128 lengths in the same run. OGAI-E's own MediaTek NPU build of Qwen3 0.6B now runs on the
  same tablet: it reads 322 and writes 38.1, and answers "Paris" (a different model from Google's Gemma 3 1B row).
  On Gemma 3 1B itself, built from Google's QAT int4 weights through our own MT6989 pipeline, OGAI-E writes 38.7
  against Google's 37.6 in the same run and reads 324 against 346, and answers "Paris".

### The same chips in a paper that tested every runtime: MLC, MNN, mllm, Genie and llama.cpp

Most rivals publish no phone numbers of their own. The fullest source is the paper
["Is Your NPU Ready for LLMs?"](https://arxiv.org/abs/2607.05475) (Table 4, October 2026). It measures every runtime
with the same 4-bit models, a 256-token prompt and a 256-token reply. The Xiaomi 15 has the S25 Ultra's chip
(SM8750), and the Xiaomi 14 has the S24's (SM8650). Our rows are our Test Lab runs at the same lengths.

| Chip and model (256 / 256) | Engine | Read tok/s | Write tok/s | Source |
|---|---|---:|---:|---|
| SM8750, Llama 3.2 1B | **OGAI-E, Hexagon NPU** | **5,736** | **80.0** | our run, S25 Ultra |
| | Qualcomm Genie 2.39, NPU | 1,748 | 23.6 | paper, Xiaomi 15 |
| | mllm, NPU | 1,716 | 50.9 | paper |
| | MNN, NPU / GPU / CPU | 1,044 / 534 / 325 | 21.1 / 60.7 / 66.6 | paper |
| | MLC LLM, GPU | | 40.1 | paper |
| | llama.cpp stock, CPU / GPU | 386 / 862 | 70.1 / 57.1 | paper |
| SM8750, Qwen2.5 1.5B | **OGAI-E, Hexagon NPU** | **4,287** | **64.4** | our run, S25 Ultra |
| | Qualcomm Genie 2.39, NPU | 1,219 | 20.7 | paper, Xiaomi 15 |
| | mllm, NPU | 815 | 32.7 | paper |
| | MNN, NPU / GPU / CPU | 694 / 406 / 259 | 16.9 / 45.8 / 49.5 | paper |
| | MLC LLM, GPU | 46 | 29.9 | paper |
| | llama.cpp stock, CPU / GPU | 329 / 681 | 53.9 / 48.6 | paper |
| SM8650, Llama 3.2 1B | **OGAI-E, Hexagon NPU** | **4,296** | **61.6** | our run, S24 Ultra |
| | mllm, NPU | 1,624 | 51.3 | paper, Xiaomi 14 |
| | MNN, NPU / GPU / CPU | 851 / 371 / 322 | 18.6 / 44.4 / 55.4 | paper |
| | MLC LLM, GPU | 189 | 20.1 | paper |
| | llama.cpp stock, CPU / GPU | 166 / 450 | 41.9 / 22.5 | paper |
| SM8650, Qwen2.5 1.5B | **OGAI-E, Hexagon NPU** | **3,044** | **48.2** | our run, S24 Ultra |
| | MNN, NPU / GPU / CPU | 594 / 273 / 260 | 14.8 / 26.2 / 45.7 | paper, Xiaomi 14 |
| | MLC LLM, GPU | 142 | 16.8 | paper |
| | llama.cpp stock, CPU / GPU | 157 / 366 | 34.5 / 31.8 | paper |

- **At the same lengths, OGAI-E reads 2.6 to 5.1 times faster than the best rival on each chip, and writes 5 to 20%
  faster.** The closest writers are stock llama.cpp and MNN on the CPU. The closest readers are Genie and mllm on
  the NPU.
- **MLC LLM publishes no Android numbers of its own.** The paper's are the only ones, and MLC's last Android app
  build is from September 2024. Cactus publishes no Android release at all.

### Tensor TPU: why it writes at half the CPU's speed

On the Pixel 10 Pro (Tensor G5), Gemma 3 1B on the same G5 NPU build (w4a16, int8 KV cache, 4,096 context), run by our app and by Google's:

| Route | Read tok/s | Write tok/s | First word, ~1,960-token prompt | First word, ~3,260-token prompt |
|---|---:|---:|---:|---:|
| OGAI-E in-app, TPU (LiteRT-LM, w4a16 int8-KV build) | 430-462 | 17.7-18.2 | 4.12 / 4.16 s | **7.12 / 7.15 s** |
| OGAI-E in-app, CPU (llama.cpp Q4_0) | about 490 at 2K, 386 at 3.3K | 36.9-38 | **4.03 / 3.96 s** | 8.45 / 8.46 s |
| Google's AI Edge Gallery 1.0.25, TPU (its Benchmark screen, 256 / 256) | 469 | 17.4 | | |

- **Our TPU route runs at Google's own speed.** Google's app gets 469 / 17.4 on the same phone; our route gets 430-462 /
  18. So the wiring isn't what holds it back: the TPU runtime and driver are.
- **The TPU reads faster only on long prompts.** At about 3,260 tokens the first word comes 1.3 s (16%) sooner than on
  the CPU. At about 1,960 tokens it ties.
- **It writes at half the CPU's speed** (17-18 against 37-38 tok/s). The model has to run the whole reply on one
  engine, because LiteRT-LM and llama.cpp can't share the prompt they've read.
- **So the router picks per request, by expected time.** `@ogai/router` ranks each chip by prompt tokens over its read
  speed plus reply tokens over its write speed, and says why in `ran_on`. On a Pixel, a 3,300-token document
  summarised in 30 tokens goes to the TPU, and a chat stays on the CPU. Reading on the TPU and writing on the CPU
  isn't possible today: LiteRT-LM doesn't let another engine take over the prompt it has read.
- **The TPU win is Gemma 4 E2B, on current firmware.** A Pixel 10 Pro XL owner posted Gallery 1.0.23 results on
  Google's forum: on the TPU, Gemma 4 E2B reads 1,955 tok/s against 257 on the CPU, and writes 19.8 against 17.5
  ([post](https://discuss.ai.google.dev/t/pixel-10-pro-xl-tensor-g5-benchmarks-gemma-4-e2b-it-tpu-vs-cpu-ai-edge-gallery-1-0-23/200708),
  15 Nov 2026). Google publishes no Pixel NPU numbers of its own.
- **Test Lab's Pixels have TPU drivers too old for it.** The phone's own log says
  `Unsupported graph version 7, runtime supports up to 6`. Test Lab runs Android 16 build CP1A.260505.005 (May 2026
  security patch) with TPU firmware `lga_tpu_20251124.0.0`, while current Pixel 10 phones run Android 17
  (CP4A.261205.008.B3, December 2026). Our app and Google's own Gallery both fail there, so on the Pixel 10 the router
  keeps chats on the CPU. On the Pixel 11 the same model runs on the TPU: see below.

Logs: in-app `[LITERT-SPEED]` lines in the tpu13-pre and tpu11-g5 Test Lab runs (27 Dec), and Gallery's results in
`videos/2026-12-28/gallery/pixel10pro-gallery-npu-1b.txt`.
### Tensor G6 (Pixel 11): the TPU wins reading and writing with Gemma 4 E2B

Test Lab's Pixel 11 phones run Android 17 (build CD1A.261005.003, October 2026 security patch), and Google's own
Tensor G6 build of Gemma 4 E2B loads on them: the graph-version error the Pixel 10 hits is gone. 256-token prompt,
256-token reply, 28 Dec 2026:

| Phone | Model | Route | Read tok/s | Write tok/s | First token |
|---|---|---|---:|---:|---:|
| Pixel 11 | Gemma 4 E2B, Google's G6 build | Google AI Edge Gallery 1.0.25, **TPU** | **5,816** | **44.6** | **0.07 s** |
| Pixel 11 Pro | Gemma 4 E2B, Google's G6 build | Gallery, TPU | 6,102 | 45.2 | 0.06 s |
| Pixel 11 Pro Fold | Gemma 4 E2B, Google's G6 build | Gallery, TPU | 6,580 | 47.1 | 0.06 s |
| Pixel 11 | Gemma 4 E2B, int4 standard file | Gallery, CPU | 855 | 21.6 | 0.35 s |
| Pixel 11 | Gemma 4 E2B, Q4_K_M | OGAI-E, CPU (4 threads) | 281 | 20.0 | |
| Pixel 11 | Gemma 4 E2B, Google's G6 build | **Off Grid AI app**, TPU (warm turn, short chat) | 4,576 | 41.4 | |
| Pixel 11 | Gemma 4 E2B, Google's G6 build | **Off Grid AI app**, TPU, 256 / 256 (warm turns, 29 Dec, rc4 dev build) | **5,293-5,457** | **41.1-41.2** | 0.25 s |
| Pixel 11 Pro XL | Gemma 4 E2B, Q4_0 | OGAI-E fork before the BF16 fix built with llama.rn's CPU flags (4 threads), **not the real llama.rn library** (256 / 32) | 433 | 30.2 | |
| Pixel 11 Pro XL | Gemma 4 E2B, Q4_0 | OGAI-E fork built with llama.rn's CPU flags (BF16 fix, 4 threads), **not yet the real llama.rn .15 library** (256 / 32) | 529 | 30.1 | |
| Pixel 11 | Gemma 4 E2B, Q4_0 | OGAI-E engine fork, KleidiAI, 6 threads, with the BF16 fix, **not yet in the app** (256 / 32) | 687 | 26.6 | |
| Pixel 11 | Gemma 4 E2B, Q4_K_M | llama.cpp before .15 (4 threads), 256 / 256 | 298 | 23.9 | |
| Pixel 11 | Gemma 4 E2B, unsloth Q4_0 (the file Android downloads) | llama.rn .15 engine with its flags (5 threads), 256 / 256, **20/20 answers** | 523 | 19.8 | |
| Pixel 11 | Gemma 3 1B, G6 AOT build (w4a16) | Gallery, TPU | 734 | 34.6 | 0.38 s |
| Pixel 11 | Gemma 3 1B, Q4_0 | OGAI-E, CPU (4 threads) | 540 | 56.7 | |

- **With Gemma 4 E2B the TPU wins both.** On the Pixel 11 it reads 6.8x faster and writes 2.1x faster than Google's
  own CPU path, and 21x / 2.2x faster than our CPU, with the first token in 0.07 s. Asked "What is the capital of France? Answer in one word." in Gallery's chat, it answers
  "Paris" on the TPU on both the Pixel 11 (91 ms) and the Pixel 11 Pro (100 ms).
- **With Gemma 3 1B the CPU still writes faster.** The G6 build of the small model reads 1.4x faster than our CPU but
  writes at 35 against 57 tok/s, so chats with it stay on the CPU.
- **The router now uses these rows.** `@ogai/router` speed rows can name a chip (`tensor-g6`) and a model
  (`gemma-4-e2b`). On a Pixel 11 a Gemma 4 E2B chat goes to the TPU for every prompt and reply length, with the CPU kept
  as the fallback; a Gemma 3 1B chat stays on the CPU; a Pixel 10 never uses the Pixel 11 rows.
- Our CPU numbers for E2B are run 1 of 2; run 2 ran hot (129 / 10.1). Gallery reads E2B faster on the CPU than our
  llama.cpp build (855 against 281): its CPU path is XNNPACK on an int4 build made for it.

- **In our own app the TPU answers too.** In the Off Grid AI app (dev build), the curated Gemma 4 E2B card offers the G6
  build (3.22 GB). It downloads, runs on the NPU, and answers "The capital of France is Paris." The first reply reads
  1,398 tok/s and writes 43.4, first word in 0.69 s. Warm turns read 4,576 and write 41.4, and the app labels them
  "Ran on the NPU".
- **The engine fork's CPU now reads Gemma 4 E2B 2.4x faster: 281 → 687 of Google's 855 (not yet in the app).** Gemma 4 keeps one big matrix,
  `per_layer_model_proj`, in BF16, and `llama-quantize` never quantizes it, so every Gemma 4 GGUF ships that way. ggml had no Arm
  path for BF16 dot products and ran them one element at a time, which took 19-26% of prompt reading. The fix is
  a NEON path: BFDOT where the build has BF16, otherwise widening to FP32 (fork `ogai` 9b3af7ac1, in llama.rn .15). On
  the same phone, the KleidiAI build at 6 threads goes from 546 to 687 tok/s and the stock build from 503 to 616.
  Writing is unchanged. On the device, both code paths match the scalar loop to 9e-7, and perplexity is 39.76 against
  40.14 on x86. Built with llama.rn's own CPU flags (no KleidiAI), the fix takes Gemma 4 E2B
  from 433 to 529 tok/s (Pixel 11 Pro XL, same Tensor G6, 4 threads). The same build with KleidiAI on 5 threads
  reads 662. These are fork builds with the app's flags; the real llama.rn .15 library is measured next. The rest of the gap to 855 is core balance:
  work split evenly across cores clocked 2.65, 3.38 and 4.11 GHz.

- **llama.rn .15 is on npm (0.13.0-b13705.15, 29 Dec) and not yet in the app.** Built with its own flags, its engine reads
  Gemma 4 E2B on the Pixel 11 CPU at 523 tok/s with unsloth's Q4_0 (673 with an all-Q4_0 file) against 298 before (256 / 256), and writes 20-26. Gallery reads 855 on
  XNNPACK but writes 21.6, so for a 1,000-token prompt and a 300-token reply we finish first (about 13 s against 15 s).
  The app keeps llama.cpp as the CPU route. Unsloth's Q4_0, the file Android downloads, answers 20 of 20 known-answer
  questions on the Pixel 11 and the Galaxy S25 Ultra, against 19 for Q4_K_M, and reads 7-19% faster; it also reads an
  image right (3 of 3, with the mmproj Android downloads). The catalog needs no change.
- **In the app, the TPU reaches 94% of Gallery's reading speed and 92% of its writing on 256 / 256.** The app
  answered "Paris" on the NPU in 789 ms, then three 256-token prompts with about 300-token replies read 4,312, 5,293 and
  5,457 tok/s and wrote 39.3, 41.1 and 41.2. Gallery's 5,816 / 44.6 came from a different Pixel 11 in Test Lab, where
  phones of one model differ by up to 30%, so the gap is within phone-to-phone spread but not yet shown on one phone.

Logs: `videos/2026-12-28/h2h-android/p11/` (Gallery results and logcat for each phone, our `summary.txt`, screen
videos; `app-chat/` for our app; `cpu-bf16/` for the BF16 fix, `cpu-bf16/e2b-256-cubs-1332/` for before / after; `app-tpu/speed256-cubs-1448/` for the app's TPU at 256 / 256, matrix efx4n6xsgi4oa; `../q40-check/` for the answer and image checks). Gallery's runs are Test Lab matrices 2oirm0cbm9roa (E2B TPU), 3fmdqhfjs0i7z (1B TPU) and 10skx1q9wgn55 (CPU);
the chat check is p11chat3 (Pixel 11, Pixel 11 Pro); ours is h2h-p11-1646.

### Snapdragon: 8-bit matrix maths for big layers, 16-bit for small ones (llama.rn .15)

The Hexagon NPU's matrix unit has two modes. W8A8 (8-bit) reads 1.6-2x faster than FP16. On models of 2B and up it
stays close to the CPU's answers: KLD about 0.015 against the CPU, lower is closer. On small models it drifts, so
from llama.rn .15 (fork `ogai` 4bfd6cae4) the engine chooses per layer. A matrix multiply 2048 wide or more runs
W8A8, and anything narrower runs FP16, on every Snapdragon from the 8 Gen 3 (v75) up. KLD is measured against the
CPU over 4 chunks of 1,024 tokens, with every run identical. Reading is pp512 tok/s, and "right" is out of 20 short
prompts with known answers (maths, facts, a JSON format):

| Phone | Model | Before (all W8A8) | .15 default | Read before → .15 | Right before / .15 |
|---|---|---:|---:|---:|---:|
| Galaxy S24 (8 Gen 3) | Gemma 3 1B | 0.075 | **0.0039** | 6,363 → 5,590 | 20 / 19 |
| Galaxy S24 (8 Gen 3) | Qwen3.5 0.8B | 0.0174 | **0.0013** | 6,090 → 5,607 | 13 / 12 |
| Galaxy S24 (8 Gen 3) | LFM3 VL 2B | 0.0145 | 0.0151 | 4,349 → 4,480 | 17 / 17 |
| Galaxy S25 Ultra (8 Elite) | LFM3 VL 2B | 0.0037 (FP16 default before) | 0.0145 | 3,518 → **6,873** | 16 / 16 |
| Galaxy S26 (8 Elite Gen 5) | LFM3 VL 2B | 0.0038 (FP16 default before) | 0.0152 | 4,858 → **8,220** | 16 / 18 |
| Galaxy S26 (8 Elite Gen 5) | Gemma 3 1B | 0.0039 (FP16 default before) | 0.0039 | 9,199 → 9,079 | 20 / 20 |

- **Small models on the S24 family get the CPU's answers back.** Gemma 3 1B goes from 0.075 to 0.0039 and keeps
  5,600 tok/s reading, about 20x the CPU's 193 to 272. The S24 Ultra and Xiaomi 14 match it (0.0039, 4,560 and
  3,768).
- **2B models on the 8 Elite chips read 1.7-2x faster** at the same writing speed, with KLD at about 0.015.
- Running the vector units alone (HVX) keeps the answers but reads no faster than the CPU (279 against 272), so it
  is not used. `GGML_HEXAGON_MM_SELECT=2` still forces FP16 everywhere, and `GGML_HEXAGON_W8A8_MIN_DIM` moves the
  cutoff. Every row, forced modes included, is in [`data/snapdragon-w8a8-cutoff.csv`](data/snapdragon-w8a8-cutoff.csv);
  logs are in `videos/2026-12-28/h2h-android/snapdragon-cutoff/`.

## Head to head on Apple

No rival publishes an M5 Pro or iPhone 17 number of its own. Apple gives ratios for MLX, not tok/s, and MLPerf has no
Apple rows. So the rival side here is the public community databases: llama.cpp's Apple Silicon table
([discussion 4167](https://github.com/ggml-org/llama.cpp/discussions/4167)), its iPhone table
([4508](https://github.com/ggml-org/llama.cpp/discussions/4508)) and [LocalScore](https://www.localscore.ai). We ran
their exact settings with OGAI-E's shipped Metal libraries (engine pack ogai-metal b13705-ogai9) on our M5 Pro
(16-core GPU, 24 GB). As a same-moment control we ran stock llama.cpp on the same file. Every row, its source, its
match type and its log is in [`data/head-to-head-apple.csv`](data/head-to-head-apple.csv).

| Mac and model | Engine | Read tok/s | Write tok/s | Source |
|---|---|---:|---:|---|
| M5 Pro 16-core, LLaMA 2 7B Q4_0 (pp512 / tg128) | **OGAI-E, Metal** | 1,214 | **66.4** | our run, rested Mac, median of 20 |
| | llama.cpp stock, same Mac, alternated with ours | 1,222 | 66.3 | our run |
| | llama.cpp, M5 Pro 16-core MacBook Pro 14 / Mac mini | **1,350** / 1,340 | 63.9 / **67.6** | [#4167](https://github.com/ggml-org/llama.cpp/discussions/4167) |
| M5 Pro, Llama 3.2 1B Q4_K_M (LocalScore's nine tests) | **OGAI-E, Metal**, 16-core | **5,975** | **248** | our run; first word 202 ms, score 1,942 |
| | llamafile (LocalScore), 20-core | 2,413 | 175 | [LocalScore](https://www.localscore.ai/accelerator/3180); first word 500 ms, score 946 |

- **OGAI-E runs at stock llama.cpp's speed.** Alternated on the same rested Mac (2 rounds of stock, ours, ours,
  stock, 5 repetitions each), it read 1,214 against 1,222 tok/s and wrote 66.4 against 66.3. The difference is
  within the run-to-run spread: both engines read anywhere from about 1,130 to 1,360.
- **Against #4167's M5 Pro rows, writing is level or ahead and reading is about 10% behind.** We write 66.4 against the
  MacBook Pro's 63.9 and the Mac mini's 67.6. Our median read is 1,214 against 1,350. Our fastest run read 1,358,
  so it's spread between runs, not a slower path. Stock llama.cpp shows the same spread on this Mac.
- **On LocalScore's nine tests we read 2.5 times faster, write 1.4 times faster and answer in under half the time,
  with 4 fewer GPU cores.** It's an estimate: we ran its prompt and reply lengths through llama-bench, not its own
  client, and took time to first word as prompt length over read speed. LocalScore only accepts llamafile results,
  so this row is ours, not on its board.
- **Earlier runs on this Mac were slower** (as low as 347 / 17.5 on the 7B), with the Mac charging from a 6% battery
  under other sessions' builds. Stock llama.cpp slowed the same way, so we've only published the rested runs.

| iPhone and model | Engine | Read tok/s | Write tok/s | Source |
|---|---|---:|---:|---|
| iPhone 17 Pro Max, Qwen3 0.6B | **OGAI-E, Metal (Q8_0)** | | **67.2** | our run |
| | ANEMLL's own app, Neural Engine (LUT6) | | 63.3 | our run of ANEMLLChat, same phone |
| iPhone 17 Pro Max, Qwen2.5 0.5B Q4_0 | OGAI-E Swift SDK, Metal | 1,029 | 163 | our run |
| iPhone 17 Pro Max (A19 Pro, 6-core GPU), TinyLlama 1.1B Q4_0 | **OGAI-E Swift SDK, Metal** | **2,182** | **96.4** | our run; first word 0.34 s at 727 tokens |
| iPhone Air (A19 Pro, 5-core GPU), TinyLlama 1.1B Q4_0 | llama.cpp | 1,811 | 87.3 | [#4508](https://github.com/ggml-org/llama.cpp/discussions/4508) |

- **On the phone, OGAI-E writes faster than ANEMLL's own app on the Neural Engine** (67.2 against 63.3 tok/s).
- **On TinyLlama, OGAI-E reads 20% faster and writes 10% faster than #4508's iPhone Air row.** It's an estimate, not
  an exact match: our A19 Pro has 6 GPU cores to the Air's 5, and our prompt is 727 tokens against 512. The model and
  prompts were copied on beforehand, and the median is of 3 runs after a warm-up.
- **Leaderboards:** LocalScore takes llamafile results only, Geekbench AI runs Core ML only, MLPerf Client has no
  public board, and MLPerf Mobile is vendor rounds. None will take an OGAI-E result today. We've listed none.

Logs: `data/h2h/apple-mac-rested-g1.txt`, `apple-mac-rested-g3.txt`, `apple-g2-iphone-tinyllama.jsonl`. Scripts:
`load/g1_llamabench_mac.sh`, `load/g3_localscore_mac.sh`, `load/g2_iphone_bench.sh`.

## A whole team on one GPU

When lots of people or agents hit the same machine at once, OGAI-E hands the work to vLLM. On one RTX PRO 6000 it
answers 64 requests at the same time at over 8,000 tokens a second, about four times what llama.cpp manages with
64 slots. Everyone gets their first word in under a quarter of a second, and the slowest reply is done in 2 seconds
instead of 8 to 10.

For one person, llama.cpp is quicker, so that's what you get when the machine is quiet. You don't pick: the router
switches once four or more requests are running, and every reply says which engine answered.

![Many requests at once: vLLM vs llama.cpp](charts/parallel-serving.svg)

| Requests at once | vLLM FP8 | vLLM BF16 | llama.cpp Q4_K_M, 64 slots | llama.cpp Q8_0, 64 slots |
|---:|---:|---:|---:|---:|
| 1 | 203 tok/s | 142 tok/s | **308 tok/s** | 225 tok/s |
| 8 | **1,550** | 1,074 | 1,426 | 1,134 |
| 32 | **5,082** | 3,467 | 1,632 | 1,415 |
| 64 | **8,217** | 5,853 | 2,172 | 1,932 |
| First word, slowest 5% at 64 | **228 ms** | 411 ms | 1,114 ms | 1,228 ms |
| Whole reply, slowest 5% at 64 | **2.0 s** | 2.9 s | 8.5 s | 9.7 s |

With a single slot, llama.cpp writes about 300 tok/s however many people are waiting, so the 64th person waits
53 seconds for their first word. That's why OGAI-E serves a busy machine with vLLM.

Watch [the run](media/2026-12-28/parallel-serving.mp4). The numbers are in
[data/parallel-serving.csv](data/parallel-serving.csv).

## What you can make

Click any still to watch the clip.

| | |
|---|---|
| [![HD video with sound](media/2026-12-25/hd-dog.jpg)](media/2026-12-25/hd-dog.mp4) [HD video with sound](media/2026-12-25/hd-dog.mp4), 5 s at 1280x704, from the desktop app's own API on the one core, 63 s with loading | [![Steam train](media/2026-12-25/hd-train.jpg)](media/2026-12-25/hd-train.mp4) [Full HD with sound](media/2026-12-25/hd-train.mp4), typed on the app's Video screen, 92 s |
| [![Portrait clip](media/2026-12-25/hd-tokyo.jpg)](media/2026-12-25/hd-tokyo.mp4) [Portrait](media/2026-12-25/hd-tokyo.mp4), same screen, 98 s | [![Coast](media/2026-12-25/hd-coast.jpg)](media/2026-12-25/hd-coast.mp4) [HD coast clip](media/2026-12-25/hd-coast.mp4) |
| [![Picture through the one API](media/2026-12-25/onecore-picture.jpg)](media/2026-12-25/onecore-picture.jpg) Picture through the one API, about 1 s once loaded | [![Small video model](media/2026-12-25/onecore-boat20.jpg)](media/2026-12-25/onecore-boat20.mp4) [Video on the one core](media/2026-12-25/onecore-boat20.mp4), 3.4 s at 832x480, made in 95 s |
| [![Video made on Windows](media/2026-12-25/windows-boat.jpg)](media/2026-12-25/windows-boat.mp4) [Video made by the app on Windows](media/2026-12-25/windows-boat.mp4) | [![Picture on the NVIDIA card](media/2026-12-28/linux-klein-1024.jpg)](media/2026-12-28/linux-klein-1024.jpg) FLUX.2 Klein at 1024 px in 3.2 s on Linux with an NVIDIA card |
| [![Picture on Windows](media/2026-12-28/windows-picture.jpg)](media/2026-12-28/windows-picture.jpg) FLUX.2 Klein at 512 px in 82 s on Windows with just the CPU, straight through the one API | |
| [Linux video](media/2026-12-28/linux-turbo-video.mp4): Wan 2.2 Turbo in 13.3 s | Windows with an NVIDIA card: [Turbo](media/2026-12-28/windows-l4-turbo-lcm.mp4), [LingBot](media/2026-12-28/windows-l4-lingbot.mp4), [Wan 2.2](media/2026-12-28/windows-l4-wan22.mp4) |

Voice works through the same API too. Here's [5 seconds of speech](media/2026-12-25/onecore-voice.mp3), made in
a fifth of a second.

## Coming next

- Google's Pixel 10 and Pixel 11 NPUs, now that the newest Tensor drivers are out.
- MediaTek's NPU, once the fix lands upstream in LiteRT-LM.
- AMD's Ryzen AI NPU, as soon as we get the hardware.
- More speed on Intel's NPU and Arm Mali GPUs, which already give right answers.

## How we measured

- **Many requests at once:** Qwen3-4B on one RTX PRO 6000 (96 GB), vLLM 0.36.0 and llama.cpp build 12415
  (`-np 64 -fa on`). Each request has its own prompt and writes 256 tokens, streamed, so no cache helps either engine.
  Each level runs three rounds after a warm-up request. Script: [parallel/run-all.sh](parallel/run-all.sh).

- **Coverage:** each engine's own docs and repos, checked on 25 and 26 Dec 2026. OGAI-E's cells come from our own
  runs on real devices.
- **Phone speed:** `llama-bench` from our llama.cpp fork on real phones in Firebase Test Lab, the same model file
  on every chip, with each NPU answer checked against the CPU.
- **Quality:** `llama-perplexity` on the same text on the CPU and the NPU.
- **In the app:** the Off Grid AI app on each phone, with the engine log showing which chip ran each step.
- **Desktop:** the pinned engine pack, checked by checksum, timing one chat, one picture and one video.
- **Charts:** `python3 make_charts.py` redraws every chart from `data/`. The interactive dashboard is
  [`index.html`](index.html): run `python3 -m http.server` here and open `http://localhost:8000/`.
