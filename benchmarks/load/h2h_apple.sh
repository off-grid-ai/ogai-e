#!/bin/zsh
# Apple head-to-head chat runs on a Mac: one engine at a time, same prompt, same client (h2h_chat.py).
# Usage: h2h_apple.sh <engine> <size>   engine: ogai-metal ogai-mlx mlx-lm llamacpp ollama lms-gguf lms-mlx
#                                     size: 4b | 1b
# Expects ~/h2h/models/{gguf,mlx}/ and ~/h2h/venv (mlx-lm). Raw JSON lines go to ~/h2h/logs/chat-<engine>-<size>.jsonl.
set -u
export PATH=/opt/homebrew/bin:$HOME/.lmstudio/bin:$HOME/.local/bin:$PATH
H=~/h2h; PY=/opt/homebrew/bin/python3.11; CTX=8192
engine=$1; size=$2
if [[ $size == 4b ]]; then
  GGUF=$H/models/gguf/Qwen3-4B-Instruct-2507-Q4_K_M.gguf; MLX=$H/models/mlx/Qwen3-4B-Instruct-2507-4bit
  OGAI_GGUF=qwen3-4b-2507; OGAI_MLX=qwen3-4b-2507-mlx; TAG=qwen3-4b
else
  GGUF=$H/models/gguf/Llama-3.2-1B-Instruct-Q4_K_M.gguf; MLX=$H/models/mlx/Llama-3.2-1B-Instruct-4bit
  OGAI_GGUF=llama-3.2-1b; OGAI_MLX=llama-3.2-1b-mlx; TAG=llama-1b
fi
GGUF_NAME=${GGUF:t:r}
OUT=$H/logs/chat-$engine-$size.jsonl
RECORDS=${RECORDS:-100}

wait_url() { for i in {1..600}; do curl -sf -m 2 "$1" >/dev/null && return 0; sleep 0.5; done; echo "never came up: $1" >&2; return 1; }
bench() { $PY $H/h2h_chat.py --records $RECORDS --label "$engine-$size" "$@" | tee $OUT; }
pids_of() { pgrep -f "$1" | tr '\n' ' '; }

case $engine in
  ogai-metal|ogai-mlx)
    model=$OGAI_GGUF; [[ $engine == ogai-mlx ]] && model=$OGAI_MLX
    pat="$GGUF_NAME"; [[ $engine == ogai-mlx ]] && pat="mlx_lm.server"
    bench --url http://127.0.0.1:17878/v1 --model $model --pid-pattern "$pat"
    ;;
  mlx-lm)
    $H/venv/bin/mlx_lm.server --model $MLX --port 18080 > $H/logs/srv-mlx-lm-$size.log 2>&1 &
    srv=$!; wait_url http://127.0.0.1:18080/v1/models
    bench --url http://127.0.0.1:18080/v1 --model $MLX --pid $srv
    kill $srv; wait $srv 2>/dev/null ;;
  llamacpp)
    llama-server -m $GGUF -ngl 99 -fa on -c $CTX --port 18081 > $H/logs/srv-llamacpp-$size.log 2>&1 &
    srv=$!; wait_url http://127.0.0.1:18081/health
    bench --url http://127.0.0.1:18081/v1 --model x --pid $srv
    kill $srv; wait $srv 2>/dev/null ;;
  ollama)
    (pgrep -x ollama >/dev/null) || { OLLAMA_FLASH_ATTENTION=1 ollama serve > $H/logs/srv-ollama.log 2>&1 & ; }
    wait_url http://127.0.0.1:11434/api/version
    if ! ollama list | grep -q "h2h-$TAG"; then
      printf 'FROM %s\nPARAMETER num_ctx %s\n' $GGUF $CTX > $H/Modelfile-$TAG
      ollama create h2h-$TAG -f $H/Modelfile-$TAG
    fi
    bench --url http://127.0.0.1:11434/v1 --model h2h-$TAG --pid-pattern "ollama runner"
    ollama stop h2h-$TAG ;;
  lms-gguf|lms-mlx)
    lms server start --port 1234 >/dev/null 2>&1; wait_url http://127.0.0.1:1234/v1/models
    lms unload --all >/dev/null 2>&1
    key=h2h-$TAG-gguf; [[ $engine == lms-mlx ]] && key=h2h-$TAG-mlx
    lms load $key --context-length $CTX --gpu max --identifier $key -y
    bench --url http://127.0.0.1:1234/v1 --model $key --pid-pattern "LM Studio Helper|llmworker|node.*lmstudio"
    lms unload --all ;;
esac
