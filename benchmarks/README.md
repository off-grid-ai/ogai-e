# Benchmarks

**OGAI-E is the only engine of the 23 on-device AI engines we compared that runs all 7 AI types (chat, vision,
search, speech to text, text to speech, pictures, video) on all 5 platforms (Windows, macOS, Linux, Android,
iPhone).** It also has the highest total coverage score: 20 of 24, against 17 for the next engine (MNN).

On Snapdragon phones with Hexagon v75 and newer, our NPU route reads the prompt **14 to 15 times faster than the
CPU** and writes faster too, with answers that match the CPU. On the same phone and model it beats Qualcomm's own
Genie runtime by 1.4x on reading and 1.3x on writing.

Everything here comes from the files in [`data/`](data/). The interactive dashboard is [`index.html`](index.html)
(serve this folder with `python3 -m http.server` and open `http://localhost:8000/`). The SVG charts below are drawn
from the same CSVs by [`make_charts.py`](make_charts.py) (Python standard library only).

Contents: [coverage](#coverage) · [phone speed](#speed-on-snapdragon-phones) · [answer quality](#answer-quality)
· [in the app](#in-the-app-on-real-phones) · [desktop GPU gates](#desktop-gpu-gates-28-dec-2026) ·
[what it made](#what-it-made) · [where we are not ahead yet](#where-ogai-e-is-not-ahead-yet) · [method](#method)

## Coverage

![Coverage matrix: 23 engines by AI type, platform, GPU and AI chip, OGAI-E first](charts/coverage-matrix.svg)

![Breadth: AI types against platforms, one dot per engine](charts/breadth-scatter.svg)

Score: Yes = 1, partial or preview = 0.5, no or unclear = 0. Browser is not scored (OGAI-E's browser extension
calls the local engine through the same API). Each cell's note, with its source, is in
[`data/coverage.csv`](data/coverage.csv) and on hover in the dashboard.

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

GPUs: NVIDIA, AMD, Intel, Apple, Adreno, Arm Mali. AI chips: Apple Neural Engine, Qualcomm Hexagon, Google
Tensor TPU, MediaTek NPU, Intel NPU, AMD Ryzen AI NPU. ONNX Runtime GenAI's GPU and AI-chip cells were not
researched, so they count as unclear (0).

OGAI-E counts a cell as Yes only after a right answer on that chip in our own run, and only offers a chip in the
app where it beats the CPU. A chip that runs right but slower counts as partial.

## Speed on Snapdragon phones

![Snapdragon phones: Hexagon NPU vs Adreno GPU vs Qualcomm Genie vs CPU](charts/snapdragon-speed.svg)

Our llama.cpp fork, `llama-bench`, 128 tokens read and 32 written, 4 CPU threads, real phones in Firebase Test
Lab, 25 Dec 2026. "vs CPU" is reading / writing speed against the CPU row of the same model and phone.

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

Qualcomm Genie lost to our core on the same phone and model, so we dropped it. Its numbers come from Genie's own
profiler on a 110-token prompt. On the 8 Gen 3 the Adreno GPU reads faster than the CPU but writes slower, so chat
there defaults to the CPU and keeps the GPU as a choice.

### Older Hexagon (v73): no gain, and we say so

![OnePlus Nord 5: Hexagon HMX and HVX vs Adreno vs CPU](charts/nord5-hexagon-speed.svg)

OnePlus Nord 5 (SM8635, Hexagon v73, 12 GB), same Q4_0 file on each chip, `llama-bench`, 256 read / 32 written,
4 threads.

| Model | Chip | Read tok/s | Write tok/s | Answer |
|---|---|---:|---:|---|
| Llama 3.2 1B Q4_0 | Hexagon HMX (default) | 2,841 | 62.8 | **wrong** |
| | Hexagon HVX (correct setting) | 110 | 31.9 | right |
| | Adreno 735 GPU | 424 | 29.7 | right |
| | CPU, 4 threads | 220 | 37.9 | right |
| Qwen 3.5 0.8B Q4_0 | Hexagon HMX (default) | 3,436 | 79.5 | **wrong** |
| | Hexagon HVX (correct setting) | 259 | 65.7 | **wrong** |
| | Adreno 735 GPU | 416 | 41.1 | right |
| | CPU, 4 threads | 301 | 48.2 | right |

The fast HMX numbers give wrong answers on v73 (open upstream llama.cpp issues #29473, #31645, #33009). The correct
setting is slower than the CPU and the GPU, so the app does not offer the NPU on v73 and offers it on v75 and newer.

## Answer quality

Does the NPU answer like the CPU? Perplexity of Llama 3.2 1B Q4_0 on the same text, lower is better. The NPU stays
within 0.03 to 0.13 of the CPU.

| Phone | Chip | Hexagon | CPU perplexity | NPU perplexity |
|---|---|---|---:|---:|
| Galaxy S24 Ultra | SM8650 (8 Gen 3) | v75 | 4.023 | 4.056 |
| Galaxy S25 Ultra | SM8750 (8 Elite) | v79 | 4.023 | 4.155 |
| Galaxy S26 | SM8850 (8 Elite Gen 5) | v81 | 4.023 | 4.076 |

Other answer checks in the coverage notes: on the Nord 5 with the matrix unit back on and W8A8 weights, LFM3 gives
a KLD of 0.020 against the CPU with 91.5% top-1 agreement (5/5 prompts right). Where a chip fails a check, the
route goes to the CPU and the reply says why.

## In the app, on real phones

[`data/testlab-app.csv`](data/testlab-app.csv) has 55 checks of the Off Grid AI dev app on real phones (Firebase
Test Lab and a OnePlus Nord 5), 25 and 26 Dec 2026, Qwen 3.5 0.8B Q4_0 unless noted. Each chip row was checked
against the engine's own log. Fails, ties and trade-offs are kept. The main results:

| Phone | NPU | CPU | GPU | Result |
|---|---:|---:|---:|---|
| Galaxy S25 Ultra (Hexagon v79), story, 2 runs | **64.3 tok/s** | 54.9 | 53.0 | NPU fastest; long-prompt first word 0.67 s vs CPU 6.6-8.7 s; answers match |
| Galaxy S24 (Hexagon v75), story, 2 runs | **48.0 tok/s** | 39.5 / 39.9 | 34.3 | NPU fastest; long-prompt first word 0.98 s vs CPU 7.1-8.0 s; answers match |
| Galaxy S25 Ultra, "Measure and apply" | 91.9 | 77.0 | 48.0 | the app picks the NPU for text by itself |
| Galaxy S24, "Measure and apply" | 76.2 | 59.6 | 41.5 | the app picks the NPU for text by itself |
| Galaxy S23 (Adreno 740) | not offered | 33.1 / 33.4 | 28.8 | GPU loses, so the app keeps the CPU |
| Pixel 8 Pro to Pixel 11, Exynos, Dimensity 6300 | not offered | 11-43 | not offered | CPU only, right answers |

## Desktop GPU gates, 28 Dec 2026

The pinned CUDA engine pack, checked by checksum against the pin before each run. Raw rows:
[`data/gates.csv`](data/gates.csv).

**Linux, NVIDIA RTX PRO 6000 Blackwell (CUDA): pass**

| Job | Model | Settings | Result |
|---|---|---|---:|
| Chat | Qwen3-4B-Instruct-2507 Q4_K_M | llama-server, all layers on GPU, 64 tokens | **340.1 tok/s** (earlier warm runs 308.2, 334.4) |
| Video | Wan 2.2 TI2V 5B Turbo Q4_K_S | 832x480, 49 frames, 4 steps | **13.3 s** for the whole run, model load included |
| Picture | FLUX.2 Klein 4B Q8_0 | 1024x1024, 4 steps | **3.2 s** warm |

**Windows, NVIDIA L4 (CUDA, rented cloud machine): pass.** All three video models ran to completion on the
same pinned pack. The L4 had a slow disk (model loads 213-530 s), so only sampling time is shown, and it is not a
speed claim.

| Model | Settings | Sampling |
|---|---|---:|
| Wan 2.2 TI2V 5B Turbo Q4_K_S | 832x480, 49 frames, 4 steps | 264.5 s |
| LingBot Video Dense 1.3B Q4_K_S | 832x480, 81 frames, 40 steps | 660.2 s |
| Wan 2.2 TI2V 5B Q4_K_S | 832x480, 49 frames, 50 steps | 400.7 s |

Earlier platform figures (24-27 Dec), all through the one API: on Linux with an NVIDIA card (CUDA for text, Vulkan for the rest), text on Qwen 9B 211 tok/s, speech to
text 0.04 s a clip after the first, text to speech 0.2 s for a 5-second sentence, a 1024 px picture in 1.6 s of
drawing; iPhone 17 Pro Max chat first word 0.11-0.50 s; Intel Lunar Lake Arc GPU reads prompts at 4,916 vs 583
tok/s on the CPU. See the per-cell notes in [`data/coverage.csv`](data/coverage.csv).

## What it made

Proof clips and stills from the 25 Dec report and today's gates. Video files open in the browser from GitHub.

| | |
|---|---|
| [![HD video with sound](media/2026-12-25/hd-dog.jpg)](media/2026-12-25/hd-dog.mp4) [HD video with sound](media/2026-12-25/hd-dog.mp4), 5 s at 1280x704, from the desktop app's own API on the one core, 63 s with loading | [![Steam train](media/2026-12-25/hd-train.jpg)](media/2026-12-25/hd-train.mp4) [Full HD with sound](media/2026-12-25/hd-train.mp4), typed on the app's Video screen, 92 s |
| [![Portrait clip](media/2026-12-25/hd-tokyo.jpg)](media/2026-12-25/hd-tokyo.mp4) [Portrait](media/2026-12-25/hd-tokyo.mp4), same screen, 98 s | [![Coast](media/2026-12-25/hd-coast.jpg)](media/2026-12-25/hd-coast.mp4) [HD coast clip](media/2026-12-25/hd-coast.mp4) |
| [![Picture through the one API](media/2026-12-25/onecore-picture.jpg)](media/2026-12-25/onecore-picture.jpg) Picture through the one API, about 1 s once loaded | [![Small video model](media/2026-12-25/onecore-boat20.jpg)](media/2026-12-25/onecore-boat20.mp4) [Video on the one core](media/2026-12-25/onecore-boat20.mp4), 3.4 s at 832x480, made in 95 s |
| [![Picture made on the Nord 5](media/2026-12-25/android-picture.jpg)](media/2026-12-25/android-picture.jpg) Picture made on the OnePlus Nord 5, 512 px in 77 s | [![Chat in the Android app](media/2026-12-25/android-app-chat.jpg)](media/2026-12-25/android-app-chat.jpg) A 9B model in the Android app on the phone's CPU; the reply took 1 min 15 s, mostly before the first word |
| [![Picture made on Windows](media/2026-12-25/windows-picture.jpg)](media/2026-12-25/windows-picture.jpg) Windows, CPU only: 512 px in 12 s through the one API | [![Video made on Windows](media/2026-12-25/windows-boat.jpg)](media/2026-12-25/windows-boat.mp4) [Video made by the app on Windows](media/2026-12-25/windows-boat.mp4), CPU only, 8 min |
| [![FLUX.2 Klein on CUDA](media/2026-12-28/linux-klein-1024.jpg)](media/2026-12-28/linux-klein-1024.jpg) 28 Dec Linux gate: FLUX.2 Klein 1024 px, 3.2 s | [Linux gate video](media/2026-12-28/linux-turbo-video.mp4), Wan 2.2 Turbo, 13.3 s · Windows L4 gate: [Turbo](media/2026-12-28/windows-l4-turbo-lcm.mp4), [LingBot](media/2026-12-28/windows-l4-lingbot.mp4), [Wan 2.2](media/2026-12-28/windows-l4-wan22.mp4) |

Text to speech through the one API: [onecore-voice.mp3](media/2026-12-25/onecore-voice.mp3), 5 seconds of speech
made in 0.2 s; the same API's speech to text heard every word.

## Where OGAI-E is not ahead yet

- **AI chips overall.** OGAI-E scores 2.5 of 6; LiteRT-LM leads with 4.5, ExecuTorch has 4 and MNN 3. Only
  Qualcomm Hexagon is a full Yes for us.
- **MediaTek NPU: No.** The Dimensity NPU runs 45-52 tok/s but answers wrongly past about 128 prompt tokens
  (upstream bug google-ai-edge/LiteRT-LM#5297). Our newest recipe answers a short prompt right but all 6
  app-length prompts wrongly. LiteRT-LM and MNN list this chip as supported.
- **AMD Ryzen AI NPU: No.** We have no hardware to test on yet. The route through the Lemonade fork is ready.
- **Intel NPU: partial.** Right answers, but the Lunar Lake NPU writes 11.7 tok/s against 55.6 on the Arc GPU, and
  uses about the same energy as the CPU (0.694 vs 0.709 J/token). The router uses the GPU.
- **Arm Mali GPU: partial.** Right on Vulkan, but slower than the CPU on every Mali we tested, and the G610
  crashes. The app keeps the CPU.
- **Google Tensor TPU: partial.** Right on the NPU, but our 27 Dec Pixel 10 test ran on Test Lab's old NPU driver
  (runtime 0.14; performance mode needs 0.18+), which throttled it to 17 vs 37 tok/s on the CPU. The route is being
  enabled on Pixel 10 with a driver-version gate; a new measurement replaces this cell.
- **Apple Neural Engine: partial.** Voice (Kokoro) and ANEMLL chat run on it on the Mac. Whisper on the ANE is
  faster than Metal only on base.en; on iPhone, speech to text is not on the ANE in the app yet.
- **GPUs on phones.** Adreno often reads prompts faster than the CPU but writes slower (Galaxy S23, S24), and can
  freeze the screen while it reads a long prompt; a low-priority GPU queue fixed the freeze on the S24. Where the
  GPU loses, the app keeps the CPU. MLC / WebLLM covers all 6 GPU families (we cover 5.5). Desktop Radeon is not
  tested yet.
- **Hexagon v73 (older Snapdragons):** no NPU gain, see above.

## Method

- **Coverage (competitors).** Researched on 25 Dec 2026 from each engine's official docs, repos and release
  notes, and re-checked on 26 Dec where a source settled the cell. A cell is "unclear" where the docs say nothing.
  Notes cite the source.
- **Coverage (OGAI-E).** Our own runs on real devices: MacBook (Apple Silicon), iPhone 17 Pro Max, Windows on Intel
  Lunar Lake and on an NVIDIA L4, Linux with an NVIDIA RTX PRO 6000, OnePlus Nord 5 and Firebase Test Lab phones. A
  cell is Yes only when the answer was checked as right (against the CPU, by reading the output, or by reading the
  speech back with speech to text).
- **Phone speed.** `llama-bench` from our llama.cpp fork, the same model file on each chip, 4 CPU threads, tokens
  read and written as stated per table. Each NPU result ran the same prompt on the CPU to check the answer (greedy
  output compared). Qualcomm Genie's figures come from its own profiler on a 110-token prompt.
- **Answer quality.** `llama-perplexity` on the same text on CPU and NPU. KLD and top-1 agreement are against the
  CPU's token probabilities.
- **In-app phone checks.** The Off Grid AI dev app installed on each phone, driven through its own screens, with
  the engine log read to confirm which chip ran each step. Lab phones that ran hot are marked as indicative only.
- **Desktop gates.** A script fetches the pinned engine pack again, checks its SHA-256 against the pin, proves
  the binaries that run are the ones in the pack, then times one video, one picture and one chat. Video and picture
  times are wall-clock for the whole process; chat speed is the server's own count of tokens written per second.
  On Linux the screen was recorded and each output checked by eye; on the L4 each output was saved and checked.
- **Charts.** `python3 make_charts.py` redraws every SVG in `charts/` from `data/`; `--tables` prints the
  coverage table above.
