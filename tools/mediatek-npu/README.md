# MediaTek NPU builds

`build.sh` turns a Hugging Face model into a `.litertlm` that runs on a MediaTek NPU through Google's LiteRT-LM
runtime. It uses Google's own export pipeline (`litert-torch export_hf`) and adds three fixes we found by comparing
our files with Google's Gemma 3 1B MT6989 build.

```sh
pip install -r requirements.txt
./build.sh gemma3-1b          # out/gemma3-1b-mt6989-c1280.litertlm, 1.0 GB
./build.sh qwen3-0.6b         # out/qwen3-0.6b-mt6989-c1280.litertlm
./build.sh gemma3-1b out MT6991   # another chip: compile again, then check it on a real phone
```

## Results

Galaxy Tab S10+ (Dimensity 9300+, MT6989), Firebase Test Lab, Google's `litert_lm_main` v0.21.0, 128-token prompt
and 128-token reply, all in one run. Every row answered "Paris".

| Build | Read tok/s | Write tok/s | First token |
|---|---:|---:|---:|
| `gemma3-1b` (this script) | 324 | 38.7 | 0.08 s |
| Google's own Gemma 3 1B MT6989 file | 346 | 37.6 | 0.08 s |
| `qwen3-0.6b` (this script; a separate run) | 322 | 38.1 | 0.09 s |

The rows in [`benchmarks/data/head-to-head-android.csv`](../../benchmarks/data/head-to-head-android.csv) carry
each run's id.

## What the script fixes, and why

- **Pinned chat metadata.** `export_hf` downloads a model's chat template from GitHub at export time. When the
  download fails it builds one from the tokenizer instead, without saying so.
  - Two identical Qwen3 builds came out different that way: one answered "Paris", the other wrote garbage on the
    0.21 runtime.
  - `recipes/*.pbtext` pins the metadata, and the script stops if the file is missing.
- **A 1,280-token cache.** This is the size Google's file uses. Our Qwen3 build read 3.4 times faster at 1,280 than at
  4,096.
- **int16 embeddings.** The pipeline hands float32 embeddings from the embedder to the NPU graph. Google's file hands
  over int16.
  - `emb16_export.py` quantizes that input like the others.
  - `emb16_graft.py` ends the embedder in a `QUANTIZE` with the same scale.
  - Against the old build in the same run, this took Gemma 3 1B from 303 to 324 tok/s reading, and Qwen3 0.6B from 303 to 322 reading and from
    30.3 to 38.1 writing.
- **Weights.** Gemma uses Google's quantization-aware int4 weights. On Gemma, 4-bit took writing from 29.7 to
  39.7 tok/s.
  - Qwen3 0.6B stays at int8.
  - Plain int4, with or without Google's Hadamard mixed recipe, made most of its replies junk.

## Calibration

`calib/ALL.jsonl` holds 48 short chat prompts, the same text for every build.
