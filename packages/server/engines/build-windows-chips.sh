#!/usr/bin/env bash
# What the Windows engine packs carry beyond our own builds: chat on an Intel NPU, chat built for ARM, and the NVIDIA
# engines. Each comes from its project's own release, pinned by hash.
#
#   packages/server/engines/build-windows-chips.sh <work dir> <x64|arm64|nvidia> <C++ runtime folder>
#
# Leaves <work dir>/<part>/, a folder for repack.sh:
#   x64     llama.cpp built with OpenVINO, for the Intel NPU
#   arm64   llama.cpp built for ARM (Vulkan and the processor); the pack's other engines run there as x64
#   nvidia  llama.cpp, stable-diffusion.cpp and whisper.cpp with CUDA, on one shared copy of NVIDIA's libraries
# The new packs, each from the published win32-x64-vulkan one:
#   repack.sh <dir> win32-x64-vulkan <version> [newer speech tools] <dir>/x64
#   AS=win32-arm64-vulkan repack.sh <dir> win32-x64-vulkan <version> [newer speech tools] <dir>/arm64
#   AS=win32-x64-cuda repack.sh <dir> win32-x64-vulkan <version> [newer speech tools] <dir>/x64 <dir>/nvidia
# Speech tools go first: a folder replaces the pack's own of that name, and what these add beside it must come after.
#
# These programs are built with Microsoft's compiler and need its C++ runtime (MSVCP140.dll and others), which a clean
# Windows does not have. <C++ runtime folder> holds x64/ and arm64/, each with those files, from Visual Studio's
# VC/Redist/MSVC/<version> (its CRT and OpenMP folders). They go beside each program: a copy on PATH loses to an older one in System32.
# Needs curl, unzip and Node. What is already in the work dir is used again.
set -euo pipefail
[ $# = 3 ] || { sed -n '2,23p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1/downloads"; W="$(cd "$1" && pwd)"; PART="$2"; VC="$(cd "$3" && pwd)"; OUT="$W/$PART"

OPENVINO=(ggml-org/llama.cpp b13718 llama-b13718-bin-win-openvino-2026.5.1-x64.zip
  4fcf19022dad083e5238429b450640f686bd13a6651ab1f1c36067f3da4bc80a)
ARM_VULKAN=(ggml-org/llama.cpp b13747 llama-b13747-bin-win-vulkan-arm64.zip
  6b469075668f117caf99a4b8da85cbc298edd4d264589c4497f662701ec46748)
ARM_CPU=(ggml-org/llama.cpp b13747 llama-b13747-bin-win-cpu-arm64.zip
  adb8c55b985bbaf6d78d0263281c1f30640c262a0a15384c0df8adb8f44aa971)
CUDA_CHAT=(off-grid-ai/llama.cpp b13747-ogai1 llama-b13747-ogai1-bin-win-cuda-12.4-x64.zip
  1c6e1794bbb60dfeff1222e94d438ce172dfeb316a3cd07b56fdcf55347c74db)
CUDA_PICTURES=(leejet/stable-diffusion.cpp master-1350-f8259ea sd-master-f8259ea-bin-win-cuda12-x64.zip
  5ba59a400fc0a705368ba3b103c478682932959d658fd9faac7eeac55f36ef77)
CUDA_SPEECH=(ggml-org/whisper.cpp b5454 whisper-bin-win-cuda-12.4.0-x64.zip
  afef0b881c500958921c3f5523b50e59ee2ec9b6f5cbd25b324c51ed308a957a)
# NVIDIA's CUDA 12.8 libraries. Chat and speech are built for 12.4, and any later 12 runs them.
CUDA_LIBRARIES=(leejet/stable-diffusion.cpp master-1350-f8259ea cudart-sd-bin-win-cu12-x64.zip
  fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d)

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# unpacked <repo> <tag> <file> <sha256>: the release file, checked, and the folder it is unpacked in.
unpacked() {
  local file="$W/downloads/$3" to="$W/unpacked/${3%.zip}"
  [ -f "$file" ] || { curl -fsSL --retry 3 -o "$file.partial" "https://github.com/$1/releases/download/$2/$3"; mv "$file.partial" "$file"; }
  [ "$(sha256 "$file")" = "$4" ] || { echo "WRONG FILE $file" >&2; return 1; }
  [ -d "$to" ] || { rm -rf "$to.partial"; mkdir -p "$to.partial"; unzip -q "$file" -d "$to.partial"; mv "$to.partial" "$to"; }
  echo "$to"
}

# holding <folder> <program>: where in an unpacked release the program is.
holding() {
  local found; found="$(find "$1" -name "$2" -type f | head -1)"
  [ -n "$found" ] || { echo "no $2 in $1" >&2; return 1; }
  dirname "$found"
}

# engine <folder in bin> <program> <x64|arm64> <unpacked> [unpacked ...]: one engine, its libraries and the C++ runtime.
engine() {
  local to="$OUT/bin/$1" program="$2" arch="$3" from; shift 3
  mkdir -p "$to"
  for from in "$@"; do cp -R "$from/." "$to/"; done
  [ -f "$to/$program" ] || { echo "$to has no $program" >&2; return 1; }
  # Debug builds of the libraries are twice the size and never loaded.
  find "$to" -name '*_debug.dll' -delete
  cp "$VC/$arch/"*.[dD][lL][lL] "$to/"
}

rm -rf "$OUT"; mkdir -p "$OUT"/{bin,licenses}
cp "$HERE/licenses/microsoft-vc-runtime.txt" "$OUT/licenses/"
case "$PART" in
  x64)
    from="$(unpacked "${OPENVINO[@]}")"
    engine llama-openvino llama-server.exe x64 "$(holding "$from" llama-server.exe)"
    # ONNX Runtime needs the C++ runtime too. beside/ adds to a folder the pack has.
    mkdir -p "$OUT/beside/bin/ort-server"; cp "$VC/x64/"*.[dD][lL][lL] "$OUT/beside/bin/ort-server/"
    ;;
  arm64)
    vulkan="$(unpacked "${ARM_VULKAN[@]}")"; cpu="$(unpacked "${ARM_CPU[@]}")"
    engine llama-cpu llama-server.exe arm64 "$(holding "$cpu" llama-server.exe)"
    # The Vulkan build loads the processor's libraries from its own folder.
    engine llama llama-server.exe arm64 "$(holding "$cpu" llama-server.exe)" "$(holding "$vulkan" llama-server.exe)"
    mkdir -p "$OUT/beside/bin/ort-server"; cp "$VC/x64/"*.[dD][lL][lL] "$OUT/beside/bin/ort-server/"
    ;;
  nvidia)
    libraries="$(unpacked "${CUDA_LIBRARIES[@]}")"
    mkdir -p "$OUT/bin/cuda-runtime"
    for name in cudart64_12.dll cublas64_12.dll cublasLt64_12.dll; do
      cp "$(holding "$libraries" "$name")/$name" "$OUT/bin/cuda-runtime/"
    done
    chat="$(unpacked "${CUDA_CHAT[@]}")"; pictures="$(unpacked "${CUDA_PICTURES[@]}")"; speech="$(unpacked "${CUDA_SPEECH[@]}")"
    engine llama-cuda llama-server.exe x64 "$(holding "$chat" llama-server.exe)"
    engine sd-cuda sd-server.exe x64 "$(holding "$pictures" sd-server.exe)"
    engine whisper-cuda whisper-server.exe x64 "$(holding "$speech" whisper-server.exe)"
    # Samples and tests, and the window library only they use.
    find "$OUT/bin/whisper-cuda" -maxdepth 1 -name '*.exe' ! -name whisper-server.exe ! -name whisper-cli.exe -delete
    rm -f "$OUT/bin/whisper-cuda/SDL2.dll"
    # One copy of NVIDIA's libraries for the three: they are over 800 MB. No program here links any other of NVIDIA's,
    # and THIRD_PARTY_NOTICES.md names each one we pass on.
    find "$OUT/bin" -not -path '*/cuda-runtime/*' \( -iname 'cudart*.dll' -o -iname 'cublas*.dll' -o -iname 'nv*.dll' \) -delete
    others="$(find "$OUT/bin" \( -iname 'cu*.dll' -o -iname 'nv*.dll' \) ! -name cudart64_12.dll ! -name cublas64_12.dll ! -name cublasLt64_12.dll)"
    [ -z "$others" ] || { echo "NVIDIA files the notices do not name: $others" >&2; exit 1; }
    cp "$HERE/licenses/nvidia-cuda.txt" "$OUT/licenses/"
    ;;
  *) echo "no Windows part $PART" >&2; exit 2 ;;
esac
node "$HERE/check-windows-dlls.mjs" "$OUT"
du -sh "$OUT"
