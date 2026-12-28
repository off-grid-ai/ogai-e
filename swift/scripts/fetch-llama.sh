#!/bin/bash
# Fetches llama.cpp's xcframework from the published @ogai/llama.rn package and gives it a Swift module map, so
# `import rnllama` works. Output: swift/Binaries/rnllama.xcframework (local builds) and, with --zip, the release zip
# plus its SwiftPM checksum.
set -euo pipefail
VERSION=${LLAMA_RN_VERSION:-0.13.0-b13705.11}
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The package's own installer downloads the signed native build and checks its sha256.
(cd "$work" && npm pack "@ogai/llama.rn@$VERSION" --silent >/dev/null && tar -xzf ogai-llama.rn-*.tgz \
  && cd package && node install/download-native-artifacts.js)
out="$here/Binaries/rnllama.xcframework"
rm -rf "$out" && mkdir -p "$here/Binaries"
cp -R "$work/package/ios/rnllama.xcframework" "$out"
for fw in "$out"/*/rnllama.framework; do
  mkdir -p "$fw/Modules"
  cat > "$fw/Modules/module.modulemap" <<'MAP'
framework module rnllama {
  header "ggml.h"
  header "ggml-alloc.h"
  header "ggml-backend.h"
  header "ggml-cpu.h"
  header "ggml-opt.h"
  header "gguf.h"
  header "llama.h"
  export *
}
MAP
done
echo "$VERSION" > "$here/Binaries/LLAMA_RN_VERSION"
echo "rnllama.xcframework from @ogai/llama.rn $VERSION -> $out"
if [ "${1:-}" = "--zip" ]; then
  (cd "$here/Binaries" && rm -f rnllama.xcframework.zip && zip -qry rnllama.xcframework.zip rnllama.xcframework)
  swift package compute-checksum "$here/Binaries/rnllama.xcframework.zip"
fi
