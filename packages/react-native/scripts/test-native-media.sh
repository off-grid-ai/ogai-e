#!/bin/bash
# The picture and clip engine's own helpers, tested on this computer: no ggml, no phone.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)/native/sdcpp"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
for test in "$HERE"/tests/*Test.cpp; do
  c++ -std=c++17 -Wall -Werror -I"$HERE" -o "$OUT/test" "$test"
  "$OUT/test"
done
