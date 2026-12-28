#!/bin/bash
# OGAI-E side of the head-to-head: runs on this Linux box only, each step under the shared GPU lock.
#
#  1. llama-bench, built from OGAI-E's shipped CUDA pack (b13705-ogai10), on the exact setups the rivals published
#     (llama.cpp's CUDA scoreboard: Llama 2 7B Q4_0, pp512 / tg128, -ngl 99, flash attention off and on).
#     The pack ships llama-bench as libllama-bench-impl.so; bench-driver.cpp is the 3-line main that calls it.
#  2. The OGAI-E server itself (npx ogai-e@0.1.0 on :17880) through /v1/chat/completions, with chat_bench.py.
#
# Three separate runs of each, the median goes in the table; raw output lands in ../data/h2h/.
set -uo pipefail
H2H=${H2H:-/data/home/h2h}
HERE=$(cd "$(dirname "$0")" && pwd)
DATA=$HERE/../data/h2h
PACK=${PACK:-/data/home/ogai-e-fresh/engines/ogai-cuda-b13705-ogai10/engine/bin/llama-cuda}
BENCH=$H2H/bench/ogai-llama-bench
mkdir -p "$DATA" "$H2H/bench"
[ -x "$BENCH" ] || g++ -O2 "$HERE/bench-driver.cpp" -o "$BENCH" -L"$PACK" -l:libllama-bench-impl.so -Wl,-rpath,"$PACK"

gpu() { flock /tmp/ogai-gpu.lock "$@"; }
snap() { nvidia-smi --query-gpu=name,power.limit,utilization.gpu,memory.used --format=csv,noheader; }

llamabench() { # tag model args...
  local tag=$1 model=$2; shift 2
  for r in 1 2 3; do
    echo "# $tag run $r $(date -Is) gpu: $(snap)" >>"$DATA/llama-bench-$tag.log"
    gpu "$BENCH" -m "$model" -o jsonl "$@" 2>>"$DATA/llama-bench-$tag.log" | tee -a "$DATA/llama-bench-$tag.jsonl"
  done
}

for step in ${STEPS:-scoreboard qwen-bench qwen-api}; do
  case $step in
  scoreboard) llamabench llama2-7b-q4_0 "$H2H/models/llama-2-7b.Q4_0.gguf" -ngl 99 -fa 0,1 -p 512 -n 128 ;;
  qwen-bench) llamabench qwen3-4b-2507-q4km "$H2H/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf" -ngl 99 -fa 1 -p 512,2048 -n 128 ;;
  qwen-api)
    echo "# $(date -Is) gpu: $(snap)" >>"$DATA/chat-ogai-e.log"
    gpu python3 "$HERE/chat_bench.py" --engine ogai-e --url http://127.0.0.1:17880 --model Qwen3-4B-Instruct-2507-GGUF \
      --runs 3 --raw "$DATA/chat-raw.jsonl" | tee -a "$DATA/chat-summary.jsonl"
    ;;
  esac
done
