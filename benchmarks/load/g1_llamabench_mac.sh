#!/bin/zsh
# G1: OGAI-E's own Metal engine on the exact test of llama.cpp discussion 4167 (LLaMA 2 7B Q4_0, pp512 / tg128,
# all layers on the GPU). A thin llama-bench front end runs against the libraries inside the OGAI-E pack
# (DYLD_LIBRARY_PATH = the pack's bin/llama), so the timed code is the code OGAI-E ships. Three invocations of
# llama-bench -r 5 (the table's own repetitions); the CSV takes the median of the three averages.
set -u
PACK=${PACK:-$HOME/.ogai-e/engines/ogai-metal-b13705-ogai9/engine/bin/llama}
BENCH=${BENCH:-$HOME/ogai-metal/build/bin/llama-bench}
MODEL=${MODEL:-$HOME/h2h/models/gguf/llama-2-7b.Q4_0.gguf}
OUT=${OUT:-$HOME/h2h/logs/g1}
mkdir -p $OUT
{
  date -u +%FT%TZ; sysctl -n machdep.cpu.brand_string hw.model hw.memsize; uptime; sysctl vm.swapusage
  system_profiler SPDisplaysDataType | grep -E "Chipset|Cores"
  shasum -a 256 $MODEL
  pgrep -fl "llama-server|sd-server|whisper-server|mlx_lm|kokoro|ollama" || true
} > $OUT/machine.txt 2>&1
for i in 1 2 3; do
  DYLD_LIBRARY_PATH=$PACK $BENCH -m $MODEL -p 512 -n 128 -ngl 99 -r 5 -o json > $OUT/run$i.json 2> $OUT/run$i.log
done
DYLD_LIBRARY_PATH=$PACK $BENCH -m $MODEL -p 512 -n 128 -ngl 99 -r 5 > $OUT/table.md 2>/dev/null
/opt/homebrew/bin/python3.11 - $OUT <<'EOF'
import json, statistics, sys, pathlib
out = pathlib.Path(sys.argv[1])
runs = [json.loads((out / f"run{i}.json").read_text()) for i in (1, 2, 3)]
for test in ("pp512", "tg128"):
    vals = [r["avg_ts"] for run in runs for r in run
            if (r["n_prompt"], r["n_gen"]) == ((512, 0) if test == "pp512" else (0, 128))]
    print(test, "averages", [round(v, 2) for v in vals], "median", round(statistics.median(vals), 2))
print("backend", runs[0][0].get("backends"), "gpu", runs[0][0].get("gpu_info"), "fa", runs[0][0].get("flash_attn"))
EOF
uptime
