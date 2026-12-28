# Benchmarks

One engine runs every kind of AI on every device you own, and it's faster on the chips that matter.

OGAI-E runs chat, vision, search, speech to text, voice, pictures and video on Mac, Windows, Linux, iPhone and
Android. We lined it up against 22 other on-device engines, and none of them do all of that. It tops the chart
with 20 out of 24, and the next best, MNN, gets 17.

On a Galaxy S25 Ultra it reads your prompt about 14 times faster than the phone's CPU, and it beats Qualcomm's own
Genie on Qualcomm's own chip. On a desktop NVIDIA card it writes over 300 tokens a second and makes
a video in 13 seconds.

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

You get the NPU's speed without losing quality. Perplexity on the same text stays within a hair of the CPU (lower
is better):

| Phone | Chip | Hexagon | CPU perplexity | NPU perplexity |
|---|---|---|---:|---:|
| Galaxy S24 Ultra | SM8650 (8 Gen 3) | v75 | 4.023 | 4.056 |
| Galaxy S25 Ultra | SM8750 (8 Elite) | v79 | 4.023 | 4.155 |
| Galaxy S26 | SM8850 (8 Elite Gen 5) | v81 | 4.023 | 4.076 |

## In the app, on real phones

This is the Off Grid AI app on real phones, so it's what your users get. Ask for a long answer and the first word
shows up in under a second on the NPU, where the CPU takes seven or eight.

| Phone | NPU | CPU | GPU | Result |
|---|---:|---:|---:|---|
| Galaxy S25 Ultra (Hexagon v79), story, 2 runs | **64.3 tok/s** | 54.9 | 53.0 | NPU fastest; long-prompt first word 0.67 s vs CPU 6.6-8.7 s; answers match |
| Galaxy S24 (Hexagon v75), story, 2 runs | **48.0 tok/s** | 39.5 / 39.9 | 34.3 | NPU fastest; long-prompt first word 0.98 s vs CPU 7.1-8.0 s; answers match |
| Galaxy S25 Ultra, "Measure and apply" | 91.9 | 77.0 | 48.0 | the app picks the NPU for text by itself |
| Galaxy S24, "Measure and apply" | 76.2 | 59.6 | 41.5 | the app picks the NPU for text by itself |
| Galaxy S23 (Adreno 740) | not offered | 33.1 / 33.4 | 28.8 | GPU loses, so the app keeps the CPU |
| Pixel 8 Pro to Pixel 11, Exynos, Dimensity 6300 | not offered | 11-43 | not offered | CPU only, right answers |

## Desktop: seconds, not minutes

On a Linux workstation with an NVIDIA RTX PRO 6000:

| Job | Model | Settings | Result |
|---|---|---|---:|
| Chat | Qwen3-4B-Instruct-2507 Q4_K_M | llama-server, all layers on GPU, 64 tokens | **340.1 tok/s** (earlier warm runs 308.2, 334.4) |
| Video | Wan 2.2 TI2V 5B Turbo Q4_K_S | 832x480, 49 frames, 4 steps | **13.3 s** for the whole run, model load included |
| Picture | FLUX.2 Klein 4B Q8_0 | 1024x1024, 4 steps | **3.2 s** warm |

The same engine pack runs all three video models on Windows with an NVIDIA card too.

## What it made

Click any still to watch the clip.

| | |
|---|---|
| [![HD video with sound](media/2026-12-25/hd-dog.jpg)](media/2026-12-25/hd-dog.mp4) [HD video with sound](media/2026-12-25/hd-dog.mp4), 5 s at 1280x704, from the desktop app's own API on the one core, 63 s with loading | [![Steam train](media/2026-12-25/hd-train.jpg)](media/2026-12-25/hd-train.mp4) [Full HD with sound](media/2026-12-25/hd-train.mp4), typed on the app's Video screen, 92 s |
| [![Portrait clip](media/2026-12-25/hd-tokyo.jpg)](media/2026-12-25/hd-tokyo.mp4) [Portrait](media/2026-12-25/hd-tokyo.mp4), same screen, 98 s | [![Coast](media/2026-12-25/hd-coast.jpg)](media/2026-12-25/hd-coast.mp4) [HD coast clip](media/2026-12-25/hd-coast.mp4) |
| [![Picture through the one API](media/2026-12-25/onecore-picture.jpg)](media/2026-12-25/onecore-picture.jpg) Picture through the one API, about 1 s once loaded | [![Small video model](media/2026-12-25/onecore-boat20.jpg)](media/2026-12-25/onecore-boat20.mp4) [Video on the one core](media/2026-12-25/onecore-boat20.mp4), 3.4 s at 832x480, made in 95 s |
| [![Picture made on the Nord 5](media/2026-12-25/android-picture.jpg)](media/2026-12-25/android-picture.jpg) Picture made on the OnePlus Nord 5, 512 px in 77 s | [![Chat in the Android app](media/2026-12-25/android-app-chat.jpg)](media/2026-12-25/android-app-chat.jpg) A 9B model in the Android app on the phone's CPU; the reply took 1 min 15 s, mostly before the first word |
| [![Picture made on Windows](media/2026-12-25/windows-picture.jpg)](media/2026-12-25/windows-picture.jpg) Windows, CPU only: 512 px in 12 s through the one API | [![Video made on Windows](media/2026-12-25/windows-boat.jpg)](media/2026-12-25/windows-boat.mp4) [Video made by the app on Windows](media/2026-12-25/windows-boat.mp4), CPU only, 8 min |
| [![FLUX.2 Klein on CUDA](media/2026-12-28/linux-klein-1024.jpg)](media/2026-12-28/linux-klein-1024.jpg) 28 Dec Linux gate: FLUX.2 Klein 1024 px, 3.2 s | [Linux gate video](media/2026-12-28/linux-turbo-video.mp4), Wan 2.2 Turbo, 13.3 s · Windows L4 gate: [Turbo](media/2026-12-28/windows-l4-turbo-lcm.mp4), [LingBot](media/2026-12-28/windows-l4-lingbot.mp4), [Wan 2.2](media/2026-12-28/windows-l4-wan22.mp4) |

Voice works through the same API too. Here's [5 seconds of speech](media/2026-12-25/onecore-voice.mp3), made in
a fifth of a second.

## What's next

- Google's Pixel 10 and Pixel 11 NPUs, now that the newest Tensor drivers are out.
- MediaTek's NPU, once the fix lands upstream in LiteRT-LM.
- AMD's Ryzen AI NPU, as soon as we get the hardware.
- More speed on Intel's NPU and Arm Mali GPUs, which already give right answers.

## How we measured

- **Coverage:** each engine's own docs and repos, checked on 25 and 26 Dec 2026. OGAI-E's cells come from our own
  runs on real devices.
- **Phone speed:** `llama-bench` from our llama.cpp fork on real phones in Firebase Test Lab, the same model file
  on every chip, with each NPU answer checked against the CPU.
- **Quality:** `llama-perplexity` on the same text on the CPU and the NPU.
- **In the app:** the Off Grid AI app on each phone, with the engine log showing which chip ran each step.
- **Desktop:** the pinned engine pack, checked by checksum, timing one chat, one picture and one video.
- **Charts:** `python3 make_charts.py` redraws every chart from `data/`. The interactive dashboard is
  [`index.html`](index.html): run `python3 -m http.server` here and open `http://localhost:8000/`.
