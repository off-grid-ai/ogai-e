#!/bin/bash
set -euo pipefail
# Gradle shows only the exit code, so name the command that failed.
trap 'echo "prepare.sh: line $LINENO failed: $BASH_COMMAND" >&2' ERR
# Everything downloaded and built goes in one folder, which OGAI_SDCPP_BUILD_DIR moves.
HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="${OGAI_SDCPP_BUILD_DIR:-$(cd "$HERE/../../.." && pwd)/.sdcpp-build}"
# picture-engine-update.yml checks a newer release here before it bumps the pin (--patches-only).
# That check resets the tree for each platform, so it never runs on the build's own checkout.
if [ "${1:-}" = "--patches-only" ] && [ -z "${OGAI_SDCPP_SOURCE:-}" ]; then
  echo "--patches-only resets its checkout: set OGAI_SDCPP_SOURCE to a scratch directory" >&2
  exit 2
fi
SOURCE="${OGAI_SDCPP_SOURCE:-$BUILD/source}"
REVISION="${OGAI_SDCPP_REVISION:-$(cat "$HERE/revision")}"
mkdir -p "$(dirname "$SOURCE")"
if [ ! -d "$SOURCE/.git" ]; then
  git clone --filter=blob:none --no-checkout https://github.com/leejet/stable-diffusion.cpp.git "$SOURCE"
fi
git -C "$SOURCE" fetch origin "$REVISION"
git -C "$SOURCE" checkout --detach "$REVISION"
git -C "$SOURCE" submodule update --init --depth 1 ggml
if [ "${1:-}" = "--patches-only" ]; then
  # Every platform's patches, each on a clean tree of the revision, as each build applies them.
  for platform in android ios; do
    git -C "$SOURCE" checkout --force --detach "$REVISION"
    git -C "$SOURCE" clean -fdq
    git -C "$SOURCE" submodule update --init --force --depth 1 ggml
    git -C "$SOURCE/ggml" clean -fdq
    bash "$HERE/apply-patches.sh" "$platform" "$SOURCE"
  done
  exit 0
fi
# Use the initialized Vulkan dispatcher for Vulkan 1.1 features (android-vulkan-dispatch.patch).
# Direct symbols are absent from Android API 24's loader even when the device supports them.
bash "$HERE/apply-patches.sh" android "$SOURCE"
# Match the header versions used by the runtime's Vulkan build. These are build
# inputs only; the device still supplies its Vulkan driver.
prepare_headers() {
  local project="$1" revision="$2" directory="$BUILD/$1-source"
  if [ ! -d "$directory/.git" ]; then git clone --filter=blob:none --no-checkout "https://github.com/KhronosGroup/$project.git" "$directory"; fi
  git -C "$directory" fetch origin "$revision"
  git -C "$directory" checkout --detach "$revision"
  cmake -S "$directory" -B "$directory/build" -DBUILD_TESTING=OFF -DCMAKE_INSTALL_PREFIX="$BUILD/vulkan-header-prefix"
  cmake --install "$directory/build"
}
prepare_headers SPIRV-Headers 01e0577914a75a2569c846778c2f93aa8e6feddd
prepare_headers Vulkan-Headers 19725e4d48082fe78e26622b15d3080ccd54112b
# For the Adreno GPU (ggml-opencl). The phone supplies its own OpenCL driver.
prepare_headers OpenCL-Headers 6fe718c31a45fe25151362a72ef041c3a1047cbd

if [ "${1:-}" = "--android" ]; then
  bash "$HERE/build-shaderc.sh"
  bash "$HERE/build-hexagon.sh"
fi

touch "$BUILD/runtime-ready"
