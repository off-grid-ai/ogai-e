#!/bin/zsh
# G2: OGAI-E Swift on the iPhone 17 Pro Max, the model and prompts copied in beforehand (no download on the phone).
# Installs the example app, copies <model> and prompt-0..3.txt into its Documents, launches it with
# --bench <model> --gen <n>, waits for BENCH DONE in bench.jsonl, copies the results back, uninstalls the app.
set -u
DEV=${DEV:-4CF4A291-280A-598C-8AC5-851073C14B30}
APPID=co.getoffgridai.ogaie.example
APP=${APP:-$HOME/h2h/ogai-e-swift/swift/Example/build/device/Build/Products/Release-iphoneos/OGAIEExample.app}
MODEL=$1; GEN=${2:-128}; OUT=${OUT:-$HOME/h2h/logs/g2}
PROMPTS=${PROMPTS:-$HOME/h2h/g2prompts}
mkdir -p $OUT
dc() { xcrun devicectl "$@" 2>&1 | tail -2; }
cp_to() { xcrun devicectl device copy to --device $DEV --domain-type appDataContainer --domain-identifier $APPID --source "$1" --destination "Documents/${1:t}" >/dev/null 2>&1; }
dc device install app --device $DEV $APP
# The first copy into a fresh container can fail with CoreDevice error 7000: copy the small prompts first, retry the model.
for f in $PROMPTS/prompt-*.txt; do cp_to $f || cp_to $f; done
cp_to $MODEL || cp_to $MODEL || { echo "MODEL COPY FAILED"; dc device uninstall app --device $DEV $APPID; exit 1; }
dc device process launch --device $DEV --terminate-existing $APPID -- --bench ${MODEL:t} --gen $GEN
for i in {1..120}; do
  sleep 5
  xcrun devicectl device copy from --device $DEV --domain-type appDataContainer --domain-identifier $APPID \
    --source Documents/bench.jsonl --destination $OUT/bench-${MODEL:t:r}.jsonl >/dev/null 2>&1 || continue
  [ $(wc -l < $OUT/bench-${MODEL:t:r}.jsonl) -ge 4 ] && break
done
cat $OUT/bench-${MODEL:t:r}.jsonl | cut -c1-300
dc device uninstall app --device $DEV $APPID
