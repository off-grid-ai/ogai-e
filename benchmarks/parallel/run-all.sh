#!/bin/bash
# Runs every engine configuration one after another on this machine and appends to $OUT.
# Needs: $B/venv (vLLM), $B/cu12 (CUDA 12 runtime for the llama.cpp build), $LLAMA (llama-server dir), models in $HF_HOME and $B/gguf.
set -uo pipefail
B=${B:-/data/home/vllm-bench}
LLAMA=${LLAMA:-/data/home/vidframes/build/linux-bin/llama-cuda}
OUT=${OUT:-$B/parallel-serving.csv}
HERE=$(cd "$(dirname "$0")" && pwd)
export HF_HOME=$B/hf
PY=$B/venv/bin/python
LEVELS=${LEVELS:-1,8,32,64}
CU12=$(ls -d $B/cu12/lib/python3.12/site-packages/nvidia/*/lib | paste -sd:)

wait_up() { for _ in $(seq 1 600); do curl -sf "$1/health" >/dev/null && return 0; sleep 1; done; return 1; }

run_vllm() { # label hf-repo weights extra-args...
  local label=$1 repo=$2 weights=$3; shift 3
  echo "== $label: vllm serve $repo $*"
  $B/venv/bin/vllm serve "$repo" --port 8000 --max-model-len 4096 --gpu-memory-utilization 0.8 --max-num-seqs 64 "$@" > "$B/log-$label.txt" 2>&1 &
  local pid=$!
  if wait_up http://127.0.0.1:8000; then
    $PY "$HERE/bench.py" --url http://127.0.0.1:8000 --model "$repo" --label "$label" --engine vllm --weights "$weights" \
      --config "vllm $($PY -c 'import vllm;print(vllm.__version__)') max-num-seqs 64 $*" --levels "$LEVELS" --out "$OUT"
  else echo "$label did not start"; tail -20 "$B/log-$label.txt"; fi
  kill $pid; wait $pid 2>/dev/null; sleep 5
}

run_llama() { # label gguf slots
  local label=$1 gguf=$2 np=$3
  echo "== $label: llama-server -np $np"
  LD_LIBRARY_PATH=$LLAMA:$CU12 $LLAMA/llama-server -m "$gguf" --port 8001 -ngl 99 -fa on -np "$np" -c $((np * 4096)) \
    --no-webui > "$B/log-$label.txt" 2>&1 &
  local pid=$!
  if wait_up http://127.0.0.1:8001; then
    local ver; ver=$(LD_LIBRARY_PATH=$LLAMA:$CU12 $LLAMA/llama-server --version 2>&1 | grep -o 'build [0-9]*' | head -1)
    $PY "$HERE/bench.py" --url http://127.0.0.1:8001 --model qwen3-4b --label "$label" --engine llama.cpp --weights "$(basename "$gguf")" \
      --config "llama.cpp $ver -np $np -fa on -c $((np * 4096))" --levels "$LEVELS" --out "$OUT"
  else echo "$label did not start"; tail -20 "$B/log-$label.txt"; fi
  kill $pid; wait $pid 2>/dev/null; sleep 3
}

for job in ${JOBS:-vllm-bf16 vllm-fp8 llama-q4-np64 llama-q8-np64 llama-q4-np1}; do
  case $job in
    vllm-bf16) run_vllm vllm-bf16 Qwen/Qwen3-4B "safetensors BF16" ;;
    vllm-fp8) run_vllm vllm-fp8 Qwen/Qwen3-4B-FP8 "safetensors FP8" ;;
    llama-q4-np64) run_llama llama.cpp-q4km-np64 $B/gguf/Qwen3-4B-Q4_K_M.gguf 64 ;;
    llama-q8-np64) run_llama llama.cpp-q8-np64 $B/gguf/Qwen3-4B-Q8_0.gguf 64 ;;
    llama-q4-np1) run_llama llama.cpp-q4km-np1 $B/gguf/Qwen3-4B-Q4_K_M.gguf 1 ;;
  esac
done
echo BENCH-DONE
