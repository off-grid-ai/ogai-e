#!/bin/zsh
# G3: LocalScore's nine tests (prompt/generated tokens, from localscore.cpp and its about page) on Llama 3.2 1B
# Instruct Q4_K_M with OGAI-E's own Metal libraries (thin llama-bench front end, DYLD_LIBRARY_PATH = the pack).
# Per test: prompt read at p tokens (-p p), writing g tokens after a p-token context (-n g -d p), TTFT = p / read.
# LocalScore's summary: mean prompt tok/s, mean gen tok/s, mean TTFT, score = 10 * cbrt(pp * tg * 1000 / ttft_ms).
set -u
PACK=${PACK:-$HOME/.ogai-e/engines/ogai-metal-b13705-ogai9/engine/bin/llama}
BENCH=${BENCH:-$HOME/ogai-metal/build/bin/llama-bench}
MODEL=${MODEL:-$HOME/h2h/models/gguf/Llama-3.2-1B-Instruct-Q4_K_M.gguf}
OUT=${OUT:-$HOME/h2h/logs/g3}
mkdir -p $OUT
TESTS=(1024/16 4096/256 2048/256 2048/768 1024/1024 1280/3072 384/1152 64/1024 16/1536)
{ date -u +%FT%TZ; uptime; sysctl vm.swapusage; shasum -a 256 $MODEL; } > $OUT/machine.txt 2>&1
for t in $TESTS; do
  p=${t%/*}; g=${t#*/}
  DYLD_LIBRARY_PATH=$PACK $BENCH -m $MODEL -ngl 99 -p $p -n 0 -r 3 -o json > $OUT/pp-$p.json 2>/dev/null
  DYLD_LIBRARY_PATH=$PACK $BENCH -m $MODEL -ngl 99 -p 0 -n $g -d $p -r 1 -o json > $OUT/tg-$p-$g.json 2>/dev/null
done
/opt/homebrew/bin/python3.11 - $OUT $TESTS <<'EOF'
import json, statistics, sys, pathlib
out = pathlib.Path(sys.argv[1]); tests = [t.split("/") for t in sys.argv[2:]]
pps, tgs, ttfts = [], [], []
for p, g in tests:
    pp = json.loads((out / f"pp-{p}.json").read_text())[0]["avg_ts"]
    tg = json.loads((out / f"tg-{p}-{g}.json").read_text())[0]["avg_ts"]
    ttft_ms = int(p) / pp * 1000
    pps.append(pp); tgs.append(tg); ttfts.append(ttft_ms)
    print(f"{p}/{g}: read {pp:.1f} tok/s, write {tg:.1f} tok/s, ttft {ttft_ms:.0f} ms")
pp, tg, tt = statistics.mean(pps), statistics.mean(tgs), statistics.mean(ttfts)
print(f"MEAN read {pp:.1f} tok/s, write {tg:.1f} tok/s, ttft {tt:.0f} ms, score {10 * (pp * tg * 1000 / tt) ** (1 / 3):.0f}")
EOF
uptime
