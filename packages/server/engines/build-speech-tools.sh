#!/usr/bin/env bash
# The two speech programs every engine pack carries beside our own engines: sherpa-onnx (Parakeet and other speech to
# text) and eSpeak NG (pronunciation for voices in more languages). build-intel-mac.sh makes its own.
#
#   packages/server/engines/build-speech-tools.sh <work dir> <linux-x64|win32-x64|darwin-arm64>
#
# Leaves <work dir>/<platform>/bin/{sherpa-onnx,espeak-ng} and licenses/, to copy into the pack's engine folder.
#   linux-x64     on the oldest Linux the pack supports (Ubuntu 22.04): the program needs that system's C library or newer
#   win32-x64     on Linux with Emscripten (the emscripten/emsdk:4.0.15 image), after linux-x64 in the same work dir, whose
#                 program makes the pronunciation data (the same files on every system). eSpeak NG is WebAssembly here,
#                 run by Node.js: Windows Defender took the native program for a trojan
#   darwin-arm64  on a Mac
# Needs CMake 3.20+, a C compiler, git and curl. What is already downloaded or built in the work dir is used again.
set -euo pipefail
[ $# = 2 ] || { sed -n '2,13p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"; W="$(cd "$1" && pwd)"; PLATFORM="$2"; OUT="$W/$PLATFORM"

# licenses/sherpa-onnx.txt lists what is built into this version: make it again when the version changes.
SHERPA_REF=v2.0.4
# GPL-3: it ships as a program of its own with its licence, never linked into ours.
ESPEAK=https://github.com/espeak-ng/espeak-ng ESPEAK_REF=4870adfa25b1a32b4361592f1be8a40337c58d6c
CMAKE=(-DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DENABLE_TESTS=OFF -DUSE_ASYNC=OFF -DUSE_MBROLA=OFF
  -DUSE_LIBSONIC=OFF -DUSE_LIBPCAUDIO=OFF -DUSE_SPEECHPLAYER=OFF)
EXE=
case "$PLATFORM" in
  linux-x64) ASSET=linux-x64-shared SHA=941e4d2617bd6cc7a57c0b5db13d1066cecaf1972c500e885bbfd754d441f4d0 ;;
  win32-x64)
    ASSET=win-x64-shared-MT-Release SHA=111d4a471e049b65137bef589837f4fdcab4d4732cc4e4a7f2412f16063d41bc EXE=.exe
    # Its own program, options and all, for engines/espeak-ng.cjs to run. It reads its data from the disk, as the native one does.
    CMAKE+=("-DCMAKE_TOOLCHAIN_FILE=$(em-config EMSCRIPTEN_ROOT)/cmake/Modules/Platform/Emscripten.cmake"
      "-DCMAKE_C_FLAGS=-include wchar.h -I$W/espeak-ng/src/ucd-tools/src/include" # before eSpeak renames the functions this one declares
      "-DCMAKE_EXE_LINKER_FLAGS=-sMODULARIZE=1 -sENVIRONMENT=node -sEXPORTED_RUNTIME_METHODS=FS,NODEFS,callMain -lnodefs.js -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB -sEXIT_RUNTIME=1")
    ;;
  darwin-arm64)
    ASSET=osx-universal2-shared SHA=b1bc569a86bedb086561a3545eade4516387938b76c5ad28bbff092e61812e2a
    CMAKE+=(-DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0)
    ;;
  *) echo "no speech tools for $PLATFORM" >&2; exit 2 ;;
esac

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

ARCHIVE="$W/$ASSET.tar.bz2"
[ -f "$ARCHIVE" ] || { curl -fsSL --retry 3 -o "$ARCHIVE.partial" \
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/$SHERPA_REF/sherpa-onnx-$SHERPA_REF-$ASSET.tar.bz2"; mv "$ARCHIVE.partial" "$ARCHIVE"; }
[ "$(sha256 "$ARCHIVE")" = "$SHA" ] || { echo "WRONG FILE $ARCHIVE" >&2; exit 1; }
[ -f "$W/sherpa-LICENSE" ] ||
  curl -fsSL --retry 3 -o "$W/sherpa-LICENSE" "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/$SHERPA_REF/LICENSE"
[ -f "$W/onnxruntime-LICENSE" ] ||
  curl -fsSL --retry 3 -o "$W/onnxruntime-LICENSE" https://raw.githubusercontent.com/microsoft/onnxruntime/v1.28.2/LICENSE
if [ ! -f "$W/espeak-ng/COPYING" ]; then
  git clone -q --filter=blob:none --no-checkout "$ESPEAK" "$W/espeak-ng"
  git -C "$W/espeak-ng" checkout -q "$ESPEAK_REF"
fi

BUILD="$W/build-$PLATFORM"
cmake -S "$W/espeak-ng" -B "$BUILD" "${CMAKE[@]}" >/dev/null
if [ "$PLATFORM" = win32-x64 ]; then
  cmake --build "$BUILD" -j --target espeak-ng-bin
  DATA="$W/linux-x64/bin/espeak-ng/espeak-ng-data"
  [ -d "$DATA" ] || { echo 'build linux-x64 first: it makes the pronunciation data' >&2; exit 1; }
else
  cmake --build "$BUILD" -j
  DATA="$BUILD/espeak-ng-data"
fi

rm -rf "$OUT" "$W/unpacked"; mkdir -p "$OUT/bin/espeak-ng" "$OUT/bin/sherpa-onnx/bin" "$OUT/licenses" "$W/unpacked"
tar -xjf "$ARCHIVE" -C "$W/unpacked" --strip-components 1
S="$OUT/bin/sherpa-onnx"
if [ "$PLATFORM" = darwin-arm64 ]; then
  mkdir "$S/lib"
  lipo "$W/unpacked/bin/sherpa-onnx-offline" -thin arm64 -output "$S/bin/sherpa-onnx-offline"
  lipo "$W/unpacked/lib/libonnxruntime.dylib" -thin arm64 -output "$S/lib/libonnxruntime.dylib"
elif [ "$PLATFORM" = win32-x64 ]; then
  cp "$W/unpacked/bin/"{sherpa-onnx-offline.exe,onnxruntime.dll,onnxruntime_providers_shared.dll} "$S/bin/"
else
  mkdir "$S/lib"
  cp "$W/unpacked/bin/sherpa-onnx-offline" "$S/bin/"; cp "$W/unpacked/lib/libonnxruntime.so" "$S/lib/"
fi
rm -rf "$W/unpacked"
cp "$W/sherpa-LICENSE" "$S/LICENSE"; cp "$W/onnxruntime-LICENSE" "$S/LICENSE-onnxruntime"
cp "$HERE/licenses/sherpa-onnx.txt" "$S/LICENSES-built-in.txt"
if [ "$PLATFORM" = win32-x64 ]; then
  ESPEAK_PROGRAM=espeak-ng.cjs; cp "$HERE/espeak-ng.cjs" "$BUILD/src/espeak-ng.wasm" "$OUT/bin/espeak-ng/"
  cp "$BUILD/src/espeak-ng.js" "$OUT/bin/espeak-ng/espeak-ng-wasm.js"
else ESPEAK_PROGRAM=espeak-ng; cp "$BUILD/src/espeak-ng" "$OUT/bin/espeak-ng/"; fi
cp -R "$DATA" "$OUT/bin/espeak-ng/"
bash "$HERE/espeak-license.sh" "$W/espeak-ng" > "$OUT/licenses/espeak-ng.txt"
if [ "$PLATFORM" = win32-x64 ]; then
  EMSCRIPTEN="$(em-config EMSCRIPTEN_ROOT)"
  { printf '\n\n==================== Emscripten, which compiled it, and musl, its C library ====================\n\n'
    cat "$EMSCRIPTEN/LICENSE"; printf '\n\n'; cat "$EMSCRIPTEN/system/lib/libc/musl/COPYRIGHT"; } >> "$OUT/licenses/espeak-ng.txt"
fi
if [ "$PLATFORM" = linux-x64 ]; then strip "$OUT/bin/espeak-ng/espeak-ng"; fi
chmod 755 "$S/bin/sherpa-onnx-offline$EXE" "$OUT/bin/espeak-ng/$ESPEAK_PROGRAM"
if [ "$PLATFORM" = darwin-arm64 ]; then
  codesign -f -s - "$S/bin/sherpa-onnx-offline" "$S/lib/libonnxruntime.dylib" "$OUT/bin/espeak-ng/espeak-ng"
fi

# Each one answers here, where this machine can run it. The last letter counts: eSpeak drops it from an unfinished line.
if [ "$PLATFORM" != win32-x64 ]; then
  case "$("$S/bin/sherpa-onnx-offline" --help 2>&1 || true)" in *[Uu]sage*) ;; *) echo 'DOES NOT START sherpa-onnx' >&2; exit 1 ;; esac
fi
ESPEAK_RUN=("$OUT/bin/espeak-ng/$ESPEAK_PROGRAM"); [ "$PLATFORM" != win32-x64 ] || ESPEAK_RUN=(node "${ESPEAK_RUN[@]}")
SAID="$(echo 'hello world' | "${ESPEAK_RUN[@]}" -q --ipa --sep=_ -b 1 -v en-us --path="$OUT/bin/espeak-ng" --stdin)"
case "$SAID" in *l_d) ;; *) echo "WRONG SOUNDS from espeak-ng: $SAID" >&2; exit 1 ;; esac
echo "$OUT"
