#!/usr/bin/env bash
# ort-server for the engine packs: search, page reading, the wake word, grammar and other small ONNX models, on every
# chip ONNX Runtime has for the computer. build-intel-mac.sh makes the one for Intel Macs.
#
#   packages/server/engines/build-ort-server.sh <work dir> <part> [C++ runtime folder]
#
# Leaves <work dir>/<part>/, a folder for repack.sh:
#   linux-x64     CUDA, WebGPU and the processor. Built on the oldest Linux the pack supports (Ubuntu 22.04)
#   darwin-arm64  Core ML, WebGPU and the processor. Built on a Mac
#   win32-x64     CUDA, WebGPU and the processor    Both on Linux or a Mac, with llvm-mingw on the PATH, and
#   win32-arm64   WebGPU and the processor          <C++ runtime folder> as in build-windows-chips.sh
#   qualcomm      what search on Qualcomm's AI chip needs beside win32-arm64, from Qualcomm's own published package.
#                 Its licence lets it go out as part of an application and not alone: never commit or publish this folder
#   linux-x64-cuda, win32-x64-cuda   bin/onnx-cuda, NVIDIA's libraries for a computer with an NVIDIA card
# Needs CMake 3.24+, a C++ compiler, Rust, git, curl, unzip and Node. What is already in the work dir is used again.
set -euo pipefail
[ $# = 2 ] || [ $# = 3 ] || { sed -n '2,17p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1/downloads"; W="$(cd "$1" && pwd)"; PART="$2"; VC="${3:-}"; OUT="$W/$PART"

# ORT_SERVER can name a local clone: for a commit that is not on GitHub yet.
ORT_SERVER="${ORT_SERVER:-https://github.com/off-grid-ai/ort-server}" ORT_SERVER_REF=7519d5523f0f876fba01c2f51f513846e48d2653
NUGET=https://api.nuget.org/v3-flatcontainer
# Microsoft's own builds of the library, which its npm package carries for every system.
RUNTIME=(onnxruntime-node-1.30.0.tgz https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.30.0.tgz
  sha512-twhs1C2C/BFkz1yc5OY0KIU2GUq6DURO7hD4bx5Q2Qy3nAMJwRXW8xU3NVczE29VA9lolLOYepoD8fjTGOfIqw==)
LINUX_CUDA=(onnxruntime-gpu-linux-1.30.0.zip
  "$NUGET/microsoft.ml.onnxruntime.gpu.linux/1.30.0/microsoft.ml.onnxruntime.gpu.linux.1.30.0.nupkg"
  sha512-vJG6Rgh/iOo4naKNzn+nXZoZIBasFzPyuRD51Sk7guqOS/h/awcg0YhLYNqVQ9228GReHZZiPz/rtYcF5JxuOA==)
QUALCOMM=(onnxruntime-qnn-2.9.0.zip
  "$NUGET/qualcomm.ml.onnxruntime.qnn/2.9.0/qualcomm.ml.onnxruntime.qnn.2.9.0.nupkg"
  sha512-G4COIUO1wg8BMFwrlQPJ/3fPBUSFFB4PJXr7ARdycgYZl9kuzCmWpGPGJidMkA7L81cPd2t10uZaNBSTKUWV7w==)
# Microsoft took down its CUDA 12 build of 1.30.0 for Windows and publishes CUDA 13 only. Off Grid AI Desktop's NVIDIA
# download holds the three files.
WINDOWS_CUDA=https://runtime.getoffgridai.co/desktop/cuda/win32/2026-12-28-auto-r82.tar.gz
WINDOWS_CUDA_SHA256=6409e4cddbef3627d77e89082b43e92c62b452432bf21e36089b398d3257fd7b
# NVIDIA's own packages: CUDA 13 for Linux and CUDA 12 for Windows, as each build above was made for.
WHEELS=https://files.pythonhosted.org/packages
NVIDIA_LINUX="9b23c3a1cfd00e47ab730c5f74c5ae75521feb803bf4e65b7870e8b6bbff5f13 88/50/3e587a53bc63b696945a9d40b61c30d4bf96d811883fd84f0b745a3981ce/nvidia_cuda_runtime-13.5.76-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl
f174229685d908a1c98313d1ac6c9acb7e5072d6c8c3830c237deb8ea3789ad8 04/00/2e4c5fea10635a4c722f5d6e6b854ab6846ece521c0f78c6fe873a84e937/nvidia_cublas-13.11.0.59-py3-none-manylinux1_x86_64.manylinux_2_5_x86_64.whl
7a1dc0a6779b2a2f16822b420f36b2c6b1e67efb9f498af913cd21a8acfda16b ba/87/2019ee052c035e2e7d41bfd2c9eee424972b547113d6f2583d5ffb52dd95/nvidia_curand-10.4.5.76-py3-none-manylinux_2_27_x86_64.whl
281e8733cf5fa4b43c062d39b4286a053567ac21f786de87a7c1794bd5e92c82 b7/93/026d80a7faa58a6df3e2fbefb68f8951362d62d91ef9a7f2cea3d586612f/nvidia_cudnn_cu13-9.29.0.40-py3-none-manylinux_2_27_x86_64.whl
f56d38bf5c3bd3cb31328384f4070700fd145cce6e62efc3e39f587855cae4bc ed/fc/8a5998eb1f67f170f761589ae9b353edc0ae4ebb7ff5270d8a25db4c23f5/nvidia_cufft-12.5.0.65-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl
6aa9dc4ff34175ec50027965859672e10adeab03aecf8b1cf67ca37b2764b313 8e/1d/dcba3aded6bd4a14f9dea04e701681969a2fdfe59e8e5eeb3c5559dcc294/nvidia_cuda_nvrtc-13.5.79-py3-none-manylinux2010_x86_64.manylinux_2_12_x86_64.whl"
NVIDIA_WINDOWS="623f43027d40d44ceadf0043f002bd25cf353e8f13ce90b9a87057019f560661 20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl
72972ebdcf504d69462d3bcd67e7b81edd25d0fb85a2c46d3ea3517666636349 52/de/823919be3b9d0ccbf1f784035423c5f18f4267fb0123558d58b813c6ec86/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl
8e018af8fa02363876860388bd10ccb89eb9ab8fb0aa749aaf58430a9f7c4891 59/df/e7c3a360be4f7b93cee39271b792669baeb3846c58a4df6dfcf187a7ffab/nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl
69e3b98a4307d9981cdb9503e252a9c7d1d760ded838b5728db98b714ba97088 3e/fe/ed733d2337cdde5af83f6520778c90d5fe6bd5e5cbca16e368e8392ae5f8/nvidia_cudnn_cu12-9.29.0.40-py3-none-win_amd64.whl
8e5bfaac795e93f80611f807d42844e8e27e340e0cde270dcb6c65386d795b80 20/ee/29955203338515b940bd4f60ffdbc073428f25ef9bfbce44c9a066aedc5c/nvidia_cufft_cu12-11.4.1.4-py3-none-win_amd64.whl"
# What page reading works with: PaddleOCR's models.
OCR=(ocr-models-1.4.2.tgz https://registry.npmjs.org/@gutenye/ocr-models/-/ocr-models-1.4.2.tgz)
OCR_SHA256='30a86f5731181461d08021402766601e4302a9b9b9666be8aff402696339cdff  ch_PP-OCRv4_det_infer.onnx
06b3e6af6c59a1ba5d53790ed8c2e4b2de389870b6cf5a97f349f3412cb269c0  ch_PP-OCRv4_rec_infer.onnx
28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7  ppocr_keys_v1.txt'

# The file's hash the way npm writes it, or as plain SHA-256.
sha512() { node -e 'const h=require("node:crypto").createHash("sha512");require("node:fs").createReadStream(process.argv[1]).on("data",d=>h.update(d)).on("end",()=>console.log("sha512-"+h.digest("base64")))' "$1"; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# fetched <name> <address> [hash]: the file in the work dir, downloaded once and checked every time.
fetched() {
  local file="$W/downloads/$1"
  [ -f "$file" ] || { curl -fsSL --retry 3 -o "$file.partial" "$2"; mv "$file.partial" "$file"; }
  case "${3:-}" in
    '') ;;
    sha512-*) [ "$(sha512 "$file")" = "$3" ] || { echo "WRONG FILE $file" >&2; return 1; } ;;
    *) [ "$(sha256 "$file")" = "$3" ] || { echo "WRONG FILE $file" >&2; return 1; } ;;
  esac
  echo "$file"
}

# nvidia <wheels> <pattern>: NVIDIA's libraries of that kind and their licences, in bin/onnx-cuda.
nvidia() {
  local to="$OUT/bin/onnx-cuda" sum file wheel; mkdir -p "$to"
  while read -r sum file; do
    wheel="$(fetched "$(basename "$file")" "$WHEELS/$file" "$sum")"
    unzip -qjo "$wheel" "$2" -d "$to"
    # License.txt in most of them, LICENSE in cuDNN's.
    unzip -Cqp "$wheel" '*/licenses/licen[cs]e*' > "$to/LICENSE-$(basename "${file%%-py3*}").txt"
  done <<< "$1"
  mkdir -p "$OUT/licenses"; cp "$HERE/licenses/nvidia-cuda.txt" "$OUT/licenses/"
}

rm -rf "$OUT"
case "$PART" in
  linux-x64-cuda)
    nvidia "$NVIDIA_LINUX" 'nvidia/*/lib/*.so.*'
    du -sh "$OUT"; exit ;;
  win32-x64-cuda)
    nvidia "$NVIDIA_WINDOWS" '*.dll'
    files=(onnxruntime.dll onnxruntime_providers_cuda.dll onnxruntime_providers_shared.dll LICENSE-onnxruntime)
    if ! [ -f "$W/windows-cuda/ready" ]; then
      rm -rf "$W/windows-cuda"; mkdir -p "$W/windows-cuda"
      sum="$(curl -fsSL "$WINDOWS_CUDA" | tee >(tar -xzf - -C "$W/windows-cuda" "${files[@]/#/bin/onnx-cuda/}"; cat >/dev/null) |
        { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; } | cut -d' ' -f1)"
      [ "$sum" = "$WINDOWS_CUDA_SHA256" ] || { echo "WRONG FILE $WINDOWS_CUDA" >&2; exit 1; }
      touch "$W/windows-cuda/ready"
    fi
    cp "${files[@]/#/$W/windows-cuda/bin/onnx-cuda/}" "$OUT/bin/onnx-cuda/"
    [ -z "$VC" ] || cp "$VC/x64/"*.[dD][lL][lL] "$OUT/bin/onnx-cuda/"
    du -sh "$OUT"; exit ;;
  qualcomm)
    package="$(fetched "${QUALCOMM[@]}")"; to="$OUT/beside/bin/ort-server/qnn"; mkdir -p "$to"
    unzip -qjo "$package" 'runtimes/win-arm64/native/*' LICENSE Qualcomm_LICENSE.pdf ThirdPartyNotices.txt -d "$to"
    # For language models, the GPU and tests.
    rm "$to/Genie.dll" "$to/QnnGpu.dll" "$to/QnnHtpNetRunExtensions.dll"
    [ -f "$to/onnxruntime_providers_qnn.dll" ] || { echo "no plugin in $package" >&2; exit 1; }
    du -sh "$OUT"; exit ;;
  linux-x64) FROM=linux/x64 EXE= ;;
  darwin-arm64) FROM=darwin/arm64 EXE= ;;
  win32-x64) FROM=win32/x64 EXE=.exe CPU=x86_64 SYSTEM=AMD64 ;;
  win32-arm64) FROM=win32/arm64 EXE=.exe CPU=aarch64 SYSTEM=ARM64 ;;
  *) echo "no ort-server part $PART" >&2; exit 2 ;;
esac
[ -z "$EXE" ] || [ -d "$VC" ] || { echo 'name the C++ runtime folder: onnxruntime.dll needs it' >&2; exit 2; }

SRC="$W/ort-server" BUILD="$W/build-$PART" LIB="$W/runtime-$PART"
[ -d "$SRC/.git" ] || git clone -q --no-checkout "$ORT_SERVER" "$SRC"
git -C "$SRC" cat-file -e "$ORT_SERVER_REF^{commit}" 2>/dev/null || git -C "$SRC" fetch -q "$ORT_SERVER" "$ORT_SERVER_REF"
git -C "$SRC" checkout -q --force "$ORT_SERVER_REF"

rm -rf "$LIB"; mkdir -p "$LIB" "$W/node-package"
tar -xzf "$(fetched "${RUNTIME[@]}")" -C "$W/node-package" package/bin/napi-v6
cp "$W/node-package/package/bin/napi-v6/$FROM/"* "$LIB/"; rm "$LIB/onnxruntime_binding.node"
# DirectML reports usage through Windows, with nothing to switch that off. WebGPU reaches the same graphics chips.
rm -f "$LIB/DirectML.dll"
[ "$PART" != linux-x64 ] || unzip -qjo "$(fetched "${LINUX_CUDA[@]}")" \
  runtimes/linux-x64/native/libonnxruntime_providers_cuda.so runtimes/linux-x64/native/libonnxruntime_providers_shared.so -d "$LIB"

CMAKE=(-DCMAKE_BUILD_TYPE=Release -DORT_RUNTIME_DIR="$LIB")
if [ -n "$EXE" ]; then
  ! command -v rustup >/dev/null || rustup target add "$CPU-pc-windows-gnullvm"
  CMAKE+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR="$SYSTEM" -DCMAKE_C_COMPILER="$CPU-w64-mingw32-clang"
    -DCMAKE_CXX_COMPILER="$CPU-w64-mingw32-clang++" -DCMAKE_AR="$(command -v "$CPU-w64-mingw32-ar")"
    -DCMAKE_CXX_FLAGS=-D_WIN32_WINNT=0x0A00 -DCMAKE_EXE_LINKER_FLAGS=-static)
elif [ "$PART" = darwin-arm64 ]; then
  export MACOSX_DEPLOYMENT_TARGET=13.0
  CMAKE+=(-DCMAKE_OSX_ARCHITECTURES=arm64)
fi
cmake -S "$SRC" -B "$BUILD" "${CMAKE[@]}"
cmake --build "$BUILD" -j "${JOBS:-4}" --target ort-server

to="$OUT/bin/ort-server"; mkdir -p "$to"/{ocr,licenses}
cp "$BUILD/ort-server$EXE" "$BUILD/chips.json" "$LIB/"* "$to/"
[ -z "$EXE" ] || { mkdir -p "$OUT/licenses"; cp "$HERE/licenses/microsoft-vc-runtime.txt" "$OUT/licenses/"
  cp "$VC/${PART#win32-}/"*.[dD][lL][lL] "$to/"; }
cp "$SRC/LICENSE" "$to/licenses/ort-server.txt"
cp -R "$SRC/"{THIRD_PARTY_NOTICES.md,third_party_licenses} "$to/licenses/"
for name in LICENSE ThirdPartyNotices.txt; do
  cp "$(fetched "onnxruntime-$name" "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.30.0/$name")" "$to/licenses/"
done
mkdir -p "$W/ocr"; tar -xzf "$(fetched "${OCR[@]}")" -C "$W/ocr" --strip-components 2 package/assets
while read -r sum name; do [ "$(sha256 "$W/ocr/$name")" = "$sum" ] || { echo "WRONG FILE $name" >&2; exit 1; }; done <<< "$OCR_SHA256"
cp "$W/ocr/ch_PP-OCRv4_det_infer.onnx" "$to/ocr/det.onnx"
cp "$W/ocr/ch_PP-OCRv4_rec_infer.onnx" "$to/ocr/rec.onnx"
cp "$W/ocr/ppocr_keys_v1.txt" "$to/ocr/dict.txt"
cp "$HERE/licenses/PaddleOCR.txt" "$to/ocr/LICENSE"
[ -z "$EXE" ] || node "$HERE/check-windows-dlls.mjs" "$OUT"
du -sh "$OUT"
