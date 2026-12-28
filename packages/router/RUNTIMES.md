# Runtimes per device and modality (research, 23 Dec 2026)

This is the seed for `engine/ranking.ts`. Each cell gives the winner, then the runner-up, with a citation.
**U** means no published benchmark; the cell names the best candidate. Our own gate runs on real devices replace
these rows as they land.

| Device | Chat (incl. MoE) | Vision | Embed | Image | Video | STT | TTS |
|---|---|---|---|---|---|---|---|
| Mac GPU | MLX, then llama.cpp Metal [A1] | U: mlx-vlm, then llama.cpp mtmd | U: llama.cpp Metal | mflux [D1], then sd.cpp | mlx-video [W1], then sd.cpp | FluidAudio on ANE [S1], then parakeet-mlx | U: mlx-audio Kokoro |
| Apple ANE | LiteRT-LM ANE [A2], then ANEMLL [A4]: wins on RAM and power, not peak speed | U: Core ML | U: Core ML | Core ML SD [D2] | none viable | FluidAudio [S1], then WhisperKit [S2] | Kokoro Core ML [T1] |
| iPhone GPU | LiteRT-LM (Gemma), then MLX-Swift (Qwen) [A3]; llama.cpp last | U: MLX-Swift | U: MLX | U: Core ML vs sd.cpp | U: sd.cpp (slow) | see ANE | see ANE |
| NVIDIA | TensorRT-LLM vs llama.cpp CUDA: contested [N1]; ik_llama.cpp for MoE split across CPU and GPU [I1] | U: llama.cpp mtmd | U: llama.cpp / ORT CUDA | U: sd.cpp CUDA | U: sd.cpp (Wan) | Parakeet on ORT [S3], then faster-whisper [S5] | U: Kokoro ONNX CUDA |
| AMD / Intel GPU | llama.cpp Vulkan (+23% over ROCm on generation) [V1] | U: llama.cpp Vulkan | U | U: sd.cpp Vulkan | U | U: whisper.cpp Vulkan | U: Kokoro on DirectML |
| x86 CPU | ik_llama.cpp [I1], then llama.cpp | U | U: ORT CPU | U: sd.cpp | impractical | Parakeet ORT INT8 [S4], then whisper.cpp | Piper [T2], then Kokoro ONNX [T3] |
| Snapdragon | NPU: Genie/QNN [Q1][Q3], then LiteRT-LM [Q4]; CPU and Adreno: MNN [M1]; Hexagon on llama.cpp gains little [Q2] | LiteRT-LM NPU [Q4] | U: LiteRT | QNN NPU SD [D3] | none viable | U: sherpa-onnx | Piper [T2]; Kokoro too slow [T2] |
| MediaTek | APU: LiteRT NeuroPilot [M2]; Mali: MNN (Mali is weak [M3]) | U: LiteRT-LM | U | U: MNN | U | U: sherpa-onnx | Piper [T2] |
| Pixel Tensor | U: LiteRT-LM via Tensor SDK; MNN on Mali | U | U | U: LiteRT GPU | U | U: sherpa-onnx | Piper |
| Exynos | U: LiteRT-LM via Exynos LiteCore; MNN | U | U | U | U | U | Piper |
| Win NPU: Snapdragon X | llama.cpp Hexagon [Q5], then ORT-GenAI QNN | U | U | U: ORT QNN | U | U: ORT QNN | U |
| Win NPU: Lunar Lake | OpenVINO GenAI NPU [O1], then LiteRT-LM GPU [A2] | U | U | U | U | U: OpenVINO | U |
| Win NPU: Ryzen AI | FastFlowLM [F1], then llama.cpp Vulkan | U | U | U: ORT VitisAI | U | U | U |

**Patterns:**
- NPUs win prompt reading and power. GPUs (MLX, LiteRT) match or beat them on answer speed, because answering is
  memory-bound.
- llama.cpp is the coverage winner everywhere and rarely the speed winner on phones or Apple chips.

## Runtimes to carry, by coverage x speed
1. **llama.cpp / ggml** (MIT). Universal fallback. NVQ2 lives here.
2. **LiteRT / LiteRT-LM** (Apache-2.0). Its NPU dispatch libraries are closed vendor binaries.
3. **MLX** family (MIT).
4. **MNN** (Apache-2.0).
5. **ONNX Runtime + GenAI** (MIT). Its QNN and VitisAI providers need closed parts.
6. **sherpa-onnx** (Apache-2.0).
7. **Core ML stack:** FluidAudio (Apache-2.0), WhisperKit (MIT), ANEMLL (MIT), ml-stable-diffusion (Apple sample
   licence).
8. **Genie / QNN** (QAIRT licence, proprietary). Optional.
9. **TensorRT-LLM** (closed TensorRT). Contested win.
10. **OpenVINO GenAI** (Apache-2.0).
11. **FastFlowLM.** Check the NPU kernel terms.
12. **ik_llama.cpp** (MIT). NVQ2 needs its own port.
13. **vLLM** (Apache-2.0). NVIDIA (CUDA) and AMD (ROCm) GPUs on Linux and WSL 2. Continuous batching and a paged KV
    cache serve many requests at once: the throughput pick when a machine serves a team, agents or batch jobs [L2].
    Reads Hugging Face safetensors, AWQ, GPTQ and FP8.

**Reached by the NVQ2 ggml fork:** llama.cpp, whisper.cpp, sd.cpp. ik_llama.cpp needs a separate port.
**Not reached:** everything else.

## Citations
- [A1] https://arxiv.org/pdf/2511.05502
- [A2] https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm
- [A3] https://dev.to/john-rocky/on-device-llm-on-iphone-which-runtime-is-fastest-mlx-vs-llamacpp-vs-litert-lm-vs-coreml-1b42
- [A4] https://insiderllm.com/guides/apple-neural-engine-llm-inference/ (community source)
- [Q1] https://www.alphaxiv.org/abs/2607.05475
- [Q2] https://arxiv.org/html/2605.27435
- [Q3] https://huggingface.co/qualcomm/Llama-v3.2-1B-Instruct
- [Q4] https://developers.googleblog.com/unlocking-peak-performance-on-qualcomm-npu-with-litert/
- [Q5] https://specpicks.com/reviews/llama-cpp-snapdragon-hexagon-npu-benchmarks-2026 (secondary source)
- [M1] https://arxiv.org/html/2506.10443v1 (self-reported)
- [M2] https://developers.googleblog.com/mediatek-npu-and-litert-powering-the-next-generation-of-on-device-ai/
- [M3] https://arxiv.org/html/2410.03613v1
- [V1] https://github.com/ggml-org/llama.cpp/discussions/10879
- [N1] https://jan.ai/post/benchmarking-nvidia-tensorrt-llm (contested by https://markaicode.com/vs/llamacpp-vs-tensorrt/)
- [I1] https://github.com/ikawrakow/ik_llama.cpp/discussions/164
- [L2] https://developers.redhat.com/articles/2025/09/30/vllm-or-llamacpp-choosing-right-llm-inference-engine-your-use-case
- [F1] https://arxiv.org/html/2602.06063v2
- [O1] https://newsroom.intel.com/?p=6376
- [S1] https://docs.fluidinference.com/reference/benchmarks and https://github.com/anvanvan/mac-whisper-speedtest
- [S2] https://arxiv.org/html/2507.10860v1
- [S3] https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2
- [S4] https://github.com/groxaxo/parakeet-tdt-0.6b-v3-fastapi-openai
- [S5] https://github.com/SYSTRAN/faster-whisper
- [T1] https://huggingface.co/mattmireles/kokoro-coreml (self-reported)
- [T2] https://voiceping-landingpage-prod.pages.dev/en/blog/research-offline-tts-eval/
- [T3] https://raw.githubusercontent.com/gauravvij/kokoro-tts-vs-supertonic-3-tts/main/results/benchmark_report.md
- [D1] https://github.com/filipstrand/mflux
- [D2] https://github.com/apple/ml-stable-diffusion
- [D3] https://www.qualcomm.com/news/onq/2023/02/worlds-first-on-device-demonstration-of-stable-diffusion-on-android
- [W1] https://modelfit.io/video/wan-2-2-5b/
