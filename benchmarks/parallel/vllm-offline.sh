#!/usr/bin/env bash
# vLLM's offline batch number, the like-for-like twin of trtllm-bench: vllm bench throughput, synthetic 1000 in /
# 1000 out, 3000 requests, every one written to full length. Same checkpoint as max-load.sh and trtllm-max-load.sh.
# Run it under the GPU lock: flock /tmp/ogai-gpu.lock bash vllm-offline.sh
set -euo pipefail
B=${B:-/data/home/vllm-bench}
MODEL=${MODEL:-nvidia/Qwen3-30B-A3B-NVFP4}
REQUESTS=${REQUESTS:-3000}
OUT=${OUT:-$B/max-load}
mkdir -p "$OUT"
export HF_HOME=$B/hf HF_HUB_OFFLINE=1 VLLM_CACHE_ROOT=$B/cache/vllm TRITON_CACHE_DIR=$B/cache/triton \
  TORCHINDUCTOR_CACHE_DIR=$B/cache/torchinductor XDG_CACHE_HOME=$B/cache VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1

read -r free total < <(nvidia-smi --query-gpu=memory.free,memory.total --format=csv,noheader,nounits | tr -d ',')
UTIL=$(python3 -c "print(round(max(0.2, ($free - 3072) / $total), 2))")
echo "GPU free ${free} MiB of ${total}: --gpu-memory-utilization $UTIL"

timeout 1800 "$B/venv/bin/vllm" bench throughput --model "$MODEL" --dataset-name random \
  --random-input-len 1000 --random-output-len 1000 --num-prompts "$REQUESTS" \
  --gpu-memory-utilization "$UTIL" --max-model-len 4096 \
  --output-json "$OUT/vllm-offline-$REQUESTS.json" 2>&1 | tee "$OUT/vllm-offline.log" | grep -E "^Throughput|GPU free|Total num"
