#!/usr/bin/env bash
# TensorRT-LLM max load on the same checkpoint and the same client as the vLLM sweep (max-load.sh), in NVIDIA's NGC
# container (nvcr.io/nvidia/tensorrt-llm/release), the way a TensorRT-LLM user runs it.
#   serve: trtllm-serve, driven by the same `vllm bench serve` (random 1000 in / 1000 out, 1000 prompts, rate inf).
#   bench: trtllm-bench throughput, NVIDIA's own method (synthetic 1000/1000, stdev 0, 3000 requests, CUDA graphs).
# Run it under the GPU lock: flock /tmp/ogai-gpu.lock bash trtllm-max-load.sh [serve|bench|both]
set -euo pipefail
MODE=${1:-both}
IMAGE=${IMAGE:-nvcr.io/nvidia/tensorrt-llm/release:1.3.0}
MODEL=${MODEL:-nvidia/Qwen3-30B-A3B-NVFP4}
B=${B:-/data/home/vllm-bench}         # vLLM venv (the bench client) and the shared HF cache
OUT=${OUT:-/data/home/trtllm-bench/max-load}
PORT=${PORT:-8013}
KV=${KV:-0.85}
PROMPTS=${PROMPTS:-1000}
REQUESTS=${REQUESTS:-3000}
NAME=ogai-trtllm-bench
mkdir -p "$OUT"
cat >"$OUT/options.yml" <<'YML'
cuda_graph_config:
  enable_padding: true
  batch_sizes: [1, 2, 4, 8, 16, 32, 64, 128, 256, 384, 512, 1024]
YML

run() { # the container: one GPU, the shared HF cache, our output folder; nothing written outside /data
  docker run --rm --name "$NAME" --gpus all --ipc host --ulimit memlock=-1 --ulimit stack=67108864 --network host \
    -e HF_HOME=/hf -e HF_HUB_OFFLINE=1 -e TRTLLM_NO_USAGE_STATS=1 -e DO_NOT_TRACK=1 \
    -v "$B/hf:/hf" -v "$OUT:/out" "$IMAGE" "$@"
}
trap 'docker rm -f $NAME >/dev/null 2>&1 || true' EXIT

if [ "$MODE" != bench ]; then
  run trtllm-serve "$MODEL" --host 127.0.0.1 --port "$PORT" --backend pytorch --max_batch_size 1024 --max_seq_len 4096 \
    --kv_cache_free_gpu_memory_fraction "$KV" --extra_llm_api_options /out/options.yml >"$OUT/serve.log" 2>&1 &
  SERVER=$!
  # Watchdog: ready within 10 minutes or give the lock back.
  for i in $(seq 300); do
    curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break
    kill -0 $SERVER 2>/dev/null || { echo "trtllm-serve exited"; tail -20 "$OUT/serve.log"; exit 1; }
    [ "$i" = 300 ] && { echo "trtllm-serve not ready after 10 minutes"; tail -20 "$OUT/serve.log"; exit 1; }
    sleep 2
  done
  HF_HOME=$B/hf HF_HUB_OFFLINE=1 "$B/venv/bin/vllm" bench serve --backend openai --base-url "http://127.0.0.1:$PORT" \
    --model "$MODEL" --dataset-name random --random-input-len 1000 --random-output-len 1000 --ignore-eos \
    --num-prompts "$PROMPTS" --request-rate inf --save-result --result-dir "$OUT" \
    --result-filename "serve-qwen3-30b-a3b-nvfp4-1000-1000.json" 2>&1 | tee "$OUT/bench-serve.log" |
    grep -E "throughput|TTFT|TPOT|Successful|Benchmark duration"
  docker rm -f "$NAME" >/dev/null
fi

if [ "$MODE" != serve ]; then
  # trtllm-bench reads the checkpoint from disk (offline it would look for a single model.safetensors on the Hub).
  SNAP=$(ls "$B/hf/hub/models--${MODEL//\//--}/snapshots" | head -1)
  LOCAL=/hf/hub/models--${MODEL//\//--}/snapshots/$SNAP
  DATA=/out/synthetic-1000-1000-$REQUESTS.jsonl
  [ -s "$OUT/synthetic-1000-1000-$REQUESTS.jsonl" ] || run trtllm-bench --model "$MODEL" -w /out/ws prepare-dataset \
    --output "$DATA" token-norm-dist --num-requests="$REQUESTS" --input-mean=1000 --output-mean=1000 \
    --input-stdev=0 --output-stdev=0 >/dev/null
  run trtllm-bench --model "$MODEL" --model_path "$LOCAL" -w /out/ws throughput --dataset "$DATA" --backend pytorch \
    --config /out/options.yml --kv_cache_free_gpu_mem_fraction "$KV" --report_json /out/report-bench.json 2>&1 |
    tee "$OUT/bench-trtllm.log" |
    grep -E "Output Throughput|Total Token Throughput|Request Throughput|Number of requests|Max Runtime Batch"
fi
