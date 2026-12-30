#!/usr/bin/env bash
# The program that tells the people in a recording apart, with its models, for every engine pack.
#
#   packages/server/engines/build-speaker-diarize.sh <engine folder> [Rust target]
#
# Leaves <engine folder>/bin/speaker-diarize. Needs Rust (rustup.rs) and Node; the target is this computer's own when
# left out. The models (33 MB, CC-BY-4.0) come from Hugging Face, or from the folder in SPEAKER_MODELS.
set -euo pipefail
[ $# = 1 ] || [ $# = 2 ] || { sed -n '2,7p' "${BASH_SOURCE[0]}" >&2; exit 2; }
CRATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/speaker-diarize"
OUT="$1/bin/speaker-diarize"; TARGET="${2:-$(rustc -vV | sed -n 's/^host: //p')}"
MODELS=https://huggingface.co/avencera/speakrs-models/resolve/67f963b6a1d94fcd4678948237b3cc8bd69bf1d8
EXE=; case "$TARGET" in *windows*) EXE=.exe ;; esac
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
cargo build --release --locked --manifest-path "$CRATE/Cargo.toml" --target "$TARGET"
rm -rf "$OUT"; mkdir -p "$OUT/models" "$OUT/licenses"
cp "${CARGO_TARGET_DIR:-$CRATE/target}/$TARGET/release/speaker-diarize$EXE" "$OUT/"
chmod 755 "$OUT/speaker-diarize$EXE"
cargo metadata --format-version 1 --locked --filter-platform "$TARGET" --manifest-path "$CRATE/Cargo.toml" |
  node "$CRATE/licences.mjs" > "$OUT/licenses/built-in.txt"

while read -r sum name; do
  if [ -n "${SPEAKER_MODELS:-}" ]; then cp "$SPEAKER_MODELS/$name" "$OUT/models/$name"
  else curl -fsSL --retry 3 -o "$OUT/models/$name" "$MODELS/$name"; fi
  [ "$(sha256 "$OUT/models/$name")" = "$sum" ] || { echo "CHANGED: $name" >&2; rm -rf "$OUT"; exit 1; }
done < "$CRATE/SHA256SUMS"
cp "$CRATE/ATTRIBUTION.txt" "$OUT/models/LICENSE.txt"
