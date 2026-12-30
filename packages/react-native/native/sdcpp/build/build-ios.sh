#!/bin/bash
# Builds stable-diffusion.cpp for iPhone as ios/Frameworks/OgaiSdCpp.xcframework. `pod install` runs it when the
# Podfile says `$OgaiMedia = true`, and it does nothing when the framework already matches the pinned engine.
#   OGAI_IOS_DEVICE_ONLY=1   leave the simulator out
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
REVISION="$(cat "$HERE/revision")"
CACHE="${OGAI_SDCPP_BUILD_DIR:-$ROOT/.sdcpp-build}"
SOURCE="${OGAI_SDCPP_SOURCE:-$CACHE/source}"
OUTPUT="$ROOT/ios/Frameworks/OgaiSdCpp.xcframework"
IOS_PATCHES=()
while IFS= read -r patch; do IOS_PATCHES+=("$patch"); done < <(bash "$HERE/apply-patches.sh" --list ios)
KEY="${OGAI_IOS_DEVICE_ONLY:-0}-$(cat "$HERE/revision" "$HERE/exports.txt" "$HERE/CMakeLists.txt" "$HERE/patches.txt" "${IOS_PATCHES[@]}" | shasum -a 256 | cut -d' ' -f1)"
if [ -f "$OUTPUT/ios-arm64/OgaiSdCpp.framework/Headers/stable-diffusion.h" ] && [ "$(cat "$OUTPUT/revision" 2>/dev/null)" = "$KEY" ]; then exit 0; fi
mkdir -p "$CACHE" "$(dirname "$OUTPUT")"
if [ ! -d "$SOURCE/.git" ]; then
  git clone --filter=blob:none --no-checkout https://github.com/leejet/stable-diffusion.cpp.git "$SOURCE"
fi
if ! git -C "$SOURCE" cat-file -e "$REVISION^{commit}" 2>/dev/null; then git -C "$SOURCE" fetch origin "$REVISION"; fi
# A --no-checkout clone already has HEAD at upstream's tip with nothing checked out, so always check out.
git -C "$SOURCE" checkout --detach "$REVISION"
git -C "$SOURCE" submodule update --init --depth 1 ggml
bash "$HERE/apply-patches.sh" ios "$SOURCE"
SDKS=(iphoneos)
if [ "${OGAI_IOS_DEVICE_ONLY:-0}" != "1" ]; then SDKS+=(iphonesimulator); fi
FRAMEWORKS=()
for SDK in "${SDKS[@]}"; do
  cmake -S "$HERE" -B "$CACHE/$SDK" -G Xcode \
    -DSD_SOURCE="$SOURCE" -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$SDK" \
    -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=17.0
  cmake --build "$CACHE/$SDK" --config Release --target stable-diffusion -- -quiet CODE_SIGNING_ALLOWED=NO
  FRAMEWORKS+=(-framework "$CACHE/$SDK/bin/Release/OgaiSdCpp.framework")
done
# Replace only this generated framework.
rm -rf "$OUTPUT"
xcodebuild -create-xcframework "${FRAMEWORKS[@]}" -output "$OUTPUT"
printf '%s\n' "$KEY" > "$OUTPUT/revision"
