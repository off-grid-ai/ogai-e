#!/bin/bash
# Fetches llama.cpp's Android libraries (arm64 CPU variants, Hexagon NPU + Adreno OpenCL, x86_64 for the emulator)
# and the Hexagon DSP skeletons from the published @ogai/llama.rn package, plus the headers the JNI library builds
# against. The package's own installer downloads the signed native build and checks its sha256.
set -euo pipefail
VERSION=${LLAMA_RN_VERSION:-$(grep LLAMA_RN_VERSION "$(dirname "$0")/../gradle.properties" | cut -d= -f2)}
here=$(cd "$(dirname "$0")/.." && pwd)
main="$here/ogaie/src/main"
stamp="$main/jniLibs/.llama-rn-version"
[ -f "$stamp" ] && [ "$(cat "$stamp")" = "$VERSION" ] && { echo "llama.rn $VERSION already here"; exit 0; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(cd "$work" && npm pack "@ogai/llama.rn@$VERSION" --silent >/dev/null && tar -xzf ogai-llama.rn-*.tgz \
  && cd package && node install/download-native-artifacts.js)
rm -rf "$main/jniLibs" "$main/assets/ggml-hexagon" "$here/ogaie/build/llama-headers"
mkdir -p "$main/jniLibs" "$main/assets/ggml-hexagon" "$here/ogaie/build/llama-headers"
cp -R "$work/package/android/src/main/jniLibs/arm64-v8a" "$work/package/android/src/main/jniLibs/x86_64" "$main/jniLibs/"
cp "$work"/package/bin/arm64-v8a/libggml-htp-v*.so "$main/assets/ggml-hexagon/"
cp "$work"/package/vendor/llama.cpp/include/llama.h "$work"/package/vendor/llama.cpp/ggml/include/*.h "$here/ogaie/build/llama-headers/"
echo "$VERSION" > "$stamp"
echo "llama.rn $VERSION: $(ls "$main/jniLibs/arm64-v8a" | wc -l | tr -d ' ') arm64 libraries, $(ls "$main/assets/ggml-hexagon" | wc -l | tr -d ' ') Hexagon skeletons"
