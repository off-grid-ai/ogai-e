#!/usr/bin/env bash
# Max-load throughput, set up like NVIDIA's TensorRT-LLM perf overview: 1000 tokens in, 1000 out, every request
# sent at once (request rate inf), one GPU. vLLM serves the model with the flags OGAI-E's vLLM route uses.
# Run it under the GPU lock: flock /tmp/ogai-gpu.lock bash max-load.sh
set -euo pipefail
B=${B:-/data/home/vllm-bench}
MODEL=${MODEL:-nvidia/Qwen3-30B-A3B-NVFP4}
PROMPTS=${PROMPTS:-1000}
PORT=${PORT:-8012}
OUT=${OUT:-$B/max-load}
# Extra vllm serve flags, for a tuned run: EXTRA="--max-num-seqs 1024 --max-num-batched-tokens 16384"
EXTRA=${EXTRA:-}
TAG=${TAG:-default}
mkdir -p "$OUT"
export HF_HOME=$B/hf VLLM_CACHE_ROOT=$B/cache/vllm TRITON_CACHE_DIR=$B/cache/triton \
  TORCHINDUCTOR_CACHE_DIR=$B/cache/torchinductor XDG_CACHE_HOME=$B/cache VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1

# Other lanes keep small servers on this GPU: take what is free, less 3 GB of headroom.
read -r free total < <(nvidia-smi --query-gpu=memory.free,memory.total --format=csv,noheader,nounits | tr -d ',')
UTIL=$(python3 -c "print(round(max(0.2, ($free - 3072) / $total), 2))")
echo "GPU free ${free} MiB of ${total}: --gpu-memory-utilization $UTIL"

"$B/venv/bin/vllm" serve "$MODEL" --host 127.0.0.1 --port "$PORT" --served-model-name "$MODEL" \
  --gpu-memory-utilization "$UTIL" --max-model-len 4096 $EXTRA >"$OUT/serve-$TAG.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null' EXIT
for _ in $(seq 600); do
  curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break
  kill -0 $SERVER 2>/dev/null || { tail -30 "$OUT/serve-$TAG.log"; exit 1; }
  sleep 2
done
grep -E "KV cache|Maximum concurrency" "$OUT/serve-$TAG.log" | tail -2

"$B/venv/bin/vllm" bench serve --backend vllm --base-url "http://127.0.0.1:$PORT" --model "$MODEL" \
  --dataset-name random --random-input-len 1000 --random-output-len 1000 --ignore-eos \
  --num-prompts "$PROMPTS" --request-rate inf \
  --save-result --result-dir "$OUT" --result-filename "qwen3-30b-a3b-nvfp4-1000-1000-$TAG.json" 2>&1 | tee "$OUT/bench-$TAG.log" | grep -E "throughput|TTFT|TPOT|Successful|Benchmark duration"
