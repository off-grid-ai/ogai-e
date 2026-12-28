#!/usr/bin/env bash
# Build one MediaTek NPU .litertlm from a recipe: export + calibrate + quantize, int16 embeddings, compile.
# Usage: build.sh <recipe> [out-dir] [soc_model]   recipes: gemma3-1b, qwen3-0.6b
# Needs the pinned Python packages in requirements.txt. Downloads the Hugging Face weights on first use.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
recipe=${1:?recipe: gemma3-1b or qwen3-0.6b}
out=${2:-$here/out}
soc=${3:-MT6989}
py=${PYTHON:-python3}
cache=1280
case "$recipe" in
  # Google's QAT int4 weights (unsloth/gemma-3-1b-it-qat is an ungated copy of google/gemma-3-1b-it-qat-int4-unquantized).
  gemma3-1b) model=unsloth/gemma-3-1b-it-qat; extra=(--quantization_recipe=dynamic_wi4_afp32) ;;
  # int8 weights: plain int4 rounding breaks a 0.6B model, so the export's default dynamic_wi8_afp32 stays.
  qwen3-0.6b) model=Qwen/Qwen3-0.6B; extra=() ;;
  *) echo "unknown recipe: $recipe" >&2; exit 2 ;;
esac
meta="$here/recipes/$recipe-c$cache.pbtext"
# export_hf otherwise fetches the chat metadata from GitHub at export time and quietly falls back to a synthesized
# template when that fails, so two identical builds could differ. The pinned file is required.
[ -s "$meta" ] || { echo "FATAL: pinned metadata $meta missing" >&2; exit 2; }
grep -q "max_num_tokens: $cache\$" "$meta" || { echo "FATAL: $meta max_num_tokens is not $cache" >&2; exit 2; }

mkdir -p "$out"; out=$(cd "$out" && pwd); work="$out/$recipe-work"; rm -rf "$work"; mkdir -p "$work"
"$py" "$here/emb16_export.py" export_hf --model="$model" --externalize_embedder --cache_length=$cache \
  --calibration_dataset_dir="$here/calib" --max_calibration_decode_steps=16 --split_cache --prefill_lengths=128 \
  --litert_lm_llm_metadata_override="$meta" --output_dir="$work/export" "${extra[@]}"

# Hand int16 embeddings from the embedder to the NPU graph, as Google's own Gemma3 MT6989 file does.
litert-lm unpack "$work/export/model.litertlm" --output-dir "$work/unpacked"
"$py" "$here/emb16_graft.py" "$work/unpacked"
litert-lm pack "$work/unpacked/model.toml" --output "$work/grafted.litertlm" --allow-overwrite \
  --weights-in-model-graph=true --dedupe-shared-weights=false

# The MediaTek compiler plugin loads the Neuron host library from ./external/neuro_pilot/v{8,9}_latest/host/lib,
# relative to the working directory: point those at the SDK pip package and compile from there.
sdk=$("$py" -I -c 'import ai_edge_litert_sdk_mediatek as s; print(s.get_sdk_path())')
for v in 8:v8_0_10 9:v9_0_3; do mkdir -p "$work/external/neuro_pilot/v${v%%:*}_latest/host"
  ln -sfn "$sdk/${v#*:}/host/lib" "$work/external/neuro_pilot/v${v%%:*}_latest/host/lib"; done
dst="$(cd "$out" && pwd)/$recipe-${soc,,}-c$cache.litertlm"
(cd "$work" && "$py" "$here/compile.py" "$work/grafted.litertlm" "$dst" "$soc")
litert-lm-peek --litertlm_file="$dst" > "$work/peek.txt" 2>/dev/null || true
if grep -q jinja_prompt_template "$work/peek.txt" && ! grep -q jinja_prompt_template "$meta"; then
  echo "FATAL: the packed metadata has a jinja template the pinned file does not" >&2; exit 3
fi
ls -la "$dst"
