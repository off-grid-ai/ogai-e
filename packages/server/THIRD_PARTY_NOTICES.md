# What the engine packs contain

OGAI-E is MIT. The engine packs it downloads (`packs.json`) also carry programs, libraries and models by others, each
under its own licence. The full texts are inside every pack: in `engine/licenses/`, or in the program's own folder.
`engines/check-licenses.mjs` stops a pack that has a program or a model without one.

| In the pack | From | Licence | Its text |
| --- | --- | --- | --- |
| `lemond`, `resources/` | [Lemonade](https://github.com/lemonade-sdk/lemonade), our fork | Apache-2.0 | `licenses/lemonade.txt` |
| `bin/llama*`, `bin/core*` | [llama.cpp](https://github.com/ggml-org/llama.cpp) and ggml | MIT | `licenses/llama.cpp.txt` |
| `bin/llama-openvino` (Windows, Intel NPU) | llama.cpp with [OpenVINO](https://github.com/openvinotoolkit/openvino) | MIT, Apache-2.0 | `bin/llama-openvino/` |
| `bin/sd*` | [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) | MIT | `licenses/stable-diffusion.cpp.txt` |
| `bin/whisper*` | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | MIT | `licenses/whisper.cpp.txt` |
| `bin/ort-server` | ort-server, with [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Apache-2.0, MIT | `bin/ort-server/licenses/` |
| `bin/ort-server/ocr` | PP-OCRv4 models from [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) | Apache-2.0 | `bin/ort-server/ocr/LICENSE` |
| `bin/speaker-diarize` | our program, with [speakrs](https://github.com/avencera/speakrs) 0.6.0 and the crates named in it | Apache-2.0, MIT and others | `bin/speaker-diarize/licenses/` |
| `bin/speaker-diarize/models` | [speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) by pyannote, converted by speakrs | CC-BY-4.0 | `bin/speaker-diarize/models/LICENSE.txt` |
| `bin/kev-runtime` (NVIDIA) | [Kev](https://github.com/jaredpalmer/kev), [PyTorch](https://github.com/pytorch/pytorch), [Python](https://github.com/astral-sh/python-build-standalone) and the packages they need | Apache-2.0, BSD-3-Clause, PSF-2.0 and others | `bin/kev-runtime/LICENSE` and each package's own |
| `models/openwakeword` of this package | [openWakeWord](https://github.com/dscripka/openWakeWord) v0.5.1, unmodified | Apache-2.0 | `models/openwakeword/LICENSE`, `NOTICE` |
| `bin/executorch-speech` | [ExecuTorch](https://github.com/pytorch/executorch) and [react-native-executorch](https://github.com/software-mansion/react-native-executorch) | BSD-3-Clause, MIT | `bin/executorch-speech/licenses/` |
| `bin/litert-server` | [LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM) | Apache-2.0 | `bin/litert-server/` |
| `bin/sherpa-onnx` | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) v2.0.4 | Apache-2.0 | `bin/sherpa-onnx/` |
| `bin/espeak-ng` | [eSpeak NG](https://github.com/espeak-ng/espeak-ng) 1.52.0 | **GPL-3.0-or-later** | `licenses/espeak-ng.txt` |
| `bin/anemll-server` (Mac) | [Anemll](https://github.com/Anemll/Anemll) | MIT | `bin/anemll-server/` |
| `bin/cuda-runtime`, `bin/onnx-cuda` (Linux, NVIDIA) | NVIDIA CUDA libraries | NVIDIA CUDA EULA | `licenses/nvidia-cuda.txt` |
| `cudart64_12.dll`, `cublas64_12.dll` and `cublasLt64_12.dll` in `bin/cuda-runtime` (Windows, NVIDIA) | NVIDIA CUDA 12.8 libraries, unmodified; redistributable under Attachment A | NVIDIA CUDA EULA | `licenses/nvidia-cuda.txt` |
| `MSVCP140*.dll`, `VCRUNTIME140*.dll` and others (Windows) | Microsoft's Visual C++ runtime | Visual Studio's redistributable terms | `licenses/microsoft-vc-runtime.txt` |
| `models/` | the models named there | as named there | `licenses/models.txt` |

## eSpeak NG

eSpeak NG is under the GPL. It ships as a separate program that OGAI-E starts and reads the output of. None of it is
linked into OGAI-E, `lemond` or any other program here, and it must stay that way.

It is built without changes from commit
[`4870adfa25b1a32b4361592f1be8a40337c58d6c`](https://github.com/espeak-ng/espeak-ng/tree/4870adfa25b1a32b4361592f1be8a40337c58d6c)
by `engines/build-speech-tools.sh` and `engines/build-intel-mac.sh`. On Windows that same source is compiled to WebAssembly
(`bin/espeak-ng/espeak-ng.cjs`), which Node.js runs as its own process; Emscripten's and musl's licences (MIT) are in the
same file. If we ever change it, we publish the changed source;
`engines/espeak-license.sh` stops the build otherwise.
