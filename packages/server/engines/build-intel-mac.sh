#!/usr/bin/env bash
# Builds the engine pack for Intel Macs, ogai-cpu-darwin-x64.tar.zst: the service (lemond), chat, pictures, speech to
# text, search and the voice, all on the processor. Metal stays out: these engines are only checked on Apple silicon's
# graphics. MLX, Core ML and LiteRT have no Intel build, so the pack doesn't name them.
#
#   packages/server/engines/build-intel-mac.sh <work dir> <pack version> [stage ...]
#
# Runs on any Mac with Xcode's tools, CMake 3.28+, Node.js, zstd, Python 3.10+ and Rust. On Apple silicon it
# cross-compiles, and Rosetta starts every program once at the end. Stages can run side by side in this order:
#   core speech ort lemond espeak   then   engines ortserver   then   pack
# With no stage it runs them all. A stage that already finished in the same work dir only rebuilds what changed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# -ge 2 ] || { sed -n '2,13p' "${BASH_SOURCE[0]}" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo 'macOS is required' >&2; exit 1; }
mkdir -p "$1"; W="$(cd "$1" && pwd)"; VERSION="$2"; shift 2
STAGES=("$@"); [ $# -gt 0 ] || STAGES=(core speech ort lemond espeak engines ortserver pack)

# The same sources as the other packs. Every ref is a full commit or a tag that is never moved.
LLAMA=https://github.com/off-grid-ai/llama.cpp LLAMA_REF=b13747-ogai1
SD=https://github.com/leejet/stable-diffusion.cpp SD_REF=43c763e8e1ea88b6fa50a0fa32d420c58ae027ff
WHISPER=https://github.com/ggml-org/whisper.cpp WHISPER_REF=d1be6fde11ac6e0407606b4e42fe72d34add8037
LEMONADE="${LEMONADE:-https://github.com/off-grid-ai/lemonade}" LEMONADE_REF=828761cbfff4e5b3bc1f88e64df512da103e03c4
# ORT_SERVER and SPEECH can name local clones: for a commit that is not on GitHub yet, and for a private source.
ORT_SERVER="${ORT_SERVER:-https://github.com/off-grid-ai/ort-server}" ORT_SERVER_REF=4a7187d9f6c73e957f44eaf7a71282a0f7cf843a
SPEECH="${SPEECH:-https://github.com/off-grid-ai/executorch-speech}" SPEECH_REF=6f5701c347ab89904e3f2fc2607c6c0a56cbc470
# The PyTorch that ExecuTorch pins (vendor/executorch/torch_pin.py), for its code generator only.
TORCH=torch==2.14.0
# Microsoft publishes no Intel Mac build of ONNX Runtime any more. sherpa-onnx's Mac archive carries a newer one for both
# chips, which ort-server runs on; the headers are Microsoft's, of the version ort-server pins.
SHERPA_REF=v2.0.4 SHERPA_SHA256=b1bc569a86bedb086561a3545eade4516387938b76c5ad28bbff092e61812e2a
OCR_VERSION=1.4.2
OCR_SHA256='30a86f5731181461d08021402766601e4302a9b9b9666be8aff402696339cdff  ch_PP-OCRv4_det_infer.onnx
06b3e6af6c59a1ba5d53790ed8c2e4b2de389870b6cf5a97f349f3412cb269c0  ch_PP-OCRv4_rec_infer.onnx
28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7  ppocr_keys_v1.txt'
ORT_VERSION=1.28.2 ORT_HEADERS=1.27.0 ORT_HEADERS_SHA256=545e81c58152353acb0d1e8bd6ce4b62f830c0961f5b3acfedc790ffd76e477a
# GPL-3: it ships as a program of its own, never linked into ours.
ESPEAK=https://github.com/espeak-ng/espeak-ng ESPEAK_REF=4870adfa25b1a32b4361592f1be8a40337c58d6c
OPENSSL_VERSION=3.5.5 OPENSSL_SHA256=b28c91532a8b65a1f983b4c28b7488174e4a01008e29ce8e69bd789f28bc2a89

MIN=13.0
JOBS="${JOBS:-$(sysctl -n hw.ncpu)}"
MAC=(-DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=x86_64 -DCMAKE_OSX_DEPLOYMENT_TARGET=$MIN)
[ "$(uname -m)" = x86_64 ] || MAC+=(-DCMAKE_SYSTEM_NAME=Darwin -DCMAKE_SYSTEM_PROCESSOR=x86_64)
if command -v ninja >/dev/null; then MAC+=(-G Ninja); fi
# Homebrew's libraries aren't on people's Macs, and on Apple silicon they are for the other chip.
MAC+=(-DCMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local")
P="$W/prefix"
# People get these programs, so the folders of the machine that built them stay out: the last match wins.
PLAIN="-ffile-prefix-map=$HOME=/home -ffile-prefix-map=$W=/ogai"
for lang in C CXX OBJC OBJCXX; do MAC+=("-DCMAKE_${lang}_FLAGS=$PLAIN"); done
export RUSTFLAGS="--remap-path-prefix=$HOME=/home --remap-path-prefix=$W=/ogai"
# Every Intel Mac that runs macOS 13 has AVX2, FMA and F16C, which ggml turns on by default for x86. Accelerate's newer
# interface is missing before macOS 13.3, where the engine would call nothing; -U comes after ggml's own -D.
FLAGS="$PLAIN -DGGML_MAX_NAME=160 -UACCELERATE_NEW_LAPACK -UACCELERATE_LAPACK_ILP64"

# Voices and models are downloads of their own; only code is needed here.
export GIT_LFS_SKIP_SMUDGE=1

say() { echo "[intel-mac] $*"; }

# source_of <name> <url> <ref> [patch]: a checkout of exactly this commit, with our patch on it.
source_of() {
  local dir="$W/src/$1"
  if [ ! -d "$dir/.git" ]; then git clone -q --filter=blob:none --no-checkout "$2" "$dir"; fi
  if [ "$(cat "$dir/.git/ogai-ready" 2>/dev/null)" = "$3 ${4:+$(shasum < "$4")}" ]; then return; fi
  # A work dir from an older version of this script may not have the commit yet.
  git -C "$dir" cat-file -e "$3^{commit}" 2>/dev/null || git -C "$dir" fetch -q --tags origin '+refs/heads/*:refs/remotes/origin/*'
  git -C "$dir" checkout -q --force "$3"
  if [ -n "${4:-}" ]; then git -C "$dir" apply "$4"; fi
  echo "$3 ${4:+$(shasum < "$4")}" > "$dir/.git/ogai-ready"
}

# The one ggml that chat, pictures and speech to text share.
stage_core() {
  source_of llama.cpp "$LLAMA" "$LLAMA_REF"
  local ggml="$W/src/ggml"
  mkdir -p "$ggml"; rsync -rlc --delete --exclude ggml.pc.in "$W/src/llama.cpp/ggml/" "$ggml/"
  # llama.cpp's copy leaves out the file ggml's own install step reads.
  [ -f "$ggml/ggml.pc.in" ] || printf 'prefix=@CMAKE_INSTALL_PREFIX@\nName: ggml\nDescription: ggml\nVersion: @GGML_VERSION@\nLibs: -L${prefix}/lib -lggml\nCflags: -I${prefix}/include\n' > "$ggml/ggml.pc.in"
  cmake -S "$ggml" -B "$W/build/core" "${MAC[@]}" -DCMAKE_C_FLAGS="$FLAGS" -DCMAKE_CXX_FLAGS="$FLAGS" \
    -DBUILD_SHARED_LIBS=ON -DGGML_METAL=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
    -DGGML_BUILD_TESTS=OFF -DGGML_BUILD_EXAMPLES=OFF -DCMAKE_INSTALL_PREFIX="$P"
  cmake --build "$W/build/core" -j "$JOBS"
  cmake --install "$W/build/core"
}

stage_engines() {
  source_of stable-diffusion.cpp "$SD" "$SD_REF" "$HERE/patches/stable-diffusion.cpp.patch"
  git -C "$W/src/stable-diffusion.cpp" submodule update -q --init --depth 1 thirdparty/libwebm thirdparty/libwebp
  source_of whisper.cpp "$WHISPER" "$WHISPER_REF" "$HERE/patches/whisper.cpp.patch"
  # Our ggml's headers first, or an engine reads its own copy's.
  local flags="$FLAGS -I$P/include"
  local common=("${MAC[@]}" -DCMAKE_C_FLAGS="$flags" -DCMAKE_CXX_FLAGS="$flags" -DBUILD_SHARED_LIBS=ON
    -DCMAKE_PREFIX_PATH="$P" -DCMAKE_FIND_ROOT_PATH="$P" -DCMAKE_DISABLE_FIND_PACKAGE_OpenSSL=ON
    -DCMAKE_DISABLE_FIND_PACKAGE_CURL=ON)
  cmake -S "$W/src/llama.cpp" -B "$W/build/llama" "${common[@]}" -DLLAMA_USE_SYSTEM_GGML=ON -DLLAMA_OPENSSL=OFF \
    -DLLAMA_CURL=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF
  cmake --build "$W/build/llama" -j "$JOBS" --target llama-server
  cmake -S "$W/src/stable-diffusion.cpp" -B "$W/build/sd" "${common[@]}" -DSD_USE_SYSTEM_GGML=ON \
    -DSD_USE_UPSTREAM_GGML=ON -DSD_GGML_SOURCE_DIR="$W/src/ggml" -DSD_BUILD_SHARED_LIBS=ON -DSD_OPENSSL=OFF \
    -DSD_SERVER_BUILD_FRONTEND=OFF
  cmake --build "$W/build/sd" -j "$JOBS" --target sd-cli sd-server
  cmake -S "$W/src/whisper.cpp" -B "$W/build/whisper" "${common[@]}" -DWHISPER_USE_SYSTEM_GGML=ON \
    -DWHISPER_BUILD_TESTS=OFF
  cmake --build "$W/build/whisper" -j "$JOBS" --target whisper-cli whisper-server
}

stage_lemond() {
  local ssl="$W/root/openssl"
  if [ ! -f "$ssl/lib/libssl.a" ]; then
    curl -fsSL --retry 3 -o "$W/openssl.tar.gz" \
      "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz"
    echo "$OPENSSL_SHA256  $W/openssl.tar.gz" | shasum -a 256 -c -
    mkdir -p "$W/src/openssl"; tar -xzf "$W/openssl.tar.gz" -C "$W/src/openssl" --strip-components 1
    (cd "$W/src/openssl" && ./Configure darwin64-x86_64-cc no-shared no-tests no-apps \
      --prefix=/openssl --openssldir=/etc/ssl --libdir=lib "-mmacosx-version-min=$MIN" &&
      make -s -j "$JOBS" build_libs && make -s install_dev DESTDIR="$W/root")
  fi
  source_of lemonade "$LEMONADE" "$LEMONADE_REF"
  cmake -S "$W/src/lemonade" -B "$W/build/lemonade" "${MAC[@]}" -DBUILD_WEB_APP=OFF -DBUILD_TAURI_APP=OFF \
    -DOPENSSL_ROOT_DIR="$ssl" -DOPENSSL_USE_STATIC_LIBS=ON -DCMAKE_FIND_ROOT_PATH="$ssl"
  cmake --build "$W/build/lemonade" -j "$JOBS" --target lemond
}

# fetched <file> <sha256> <url>: the file in the work dir, downloaded once and checked every time.
fetched() {
  [ -f "$W/$1" ] || { curl -fsSL --retry 3 -o "$W/$1.partial" "$3"; mv "$W/$1.partial" "$W/$1"; }
  echo "$2  $W/$1" | shasum -a 256 -c - >/dev/null || { rm -f "$W/$1"; say "WRONG FILE $1"; exit 1; }
}

# ONNX Runtime laid out as Microsoft's archives are, which is what ort-server reads, and sherpa-onnx's own program.
stage_ort() {
  fetched sherpa.tar.bz2 "$SHERPA_SHA256" \
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/$SHERPA_REF/sherpa-onnx-$SHERPA_REF-osx-universal2-shared.tar.bz2"
  fetched ort-headers.tgz "$ORT_HEADERS_SHA256" \
    "https://github.com/microsoft/onnxruntime/releases/download/v$ORT_HEADERS/onnxruntime-osx-arm64-$ORT_HEADERS.tgz"
  [ -f "$W/sherpa-LICENSE" ] ||
    curl -fsSL --retry 3 -o "$W/sherpa-LICENSE" "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/$SHERPA_REF/LICENSE"
  rm -rf "$W/ort" "$W/ort-headers" "$W/sherpa" "$W/sherpa-both"
  mkdir -p "$W/ort/lib" "$W/ort-headers" "$W/sherpa/bin" "$W/sherpa/lib" "$W/sherpa-both"
  tar -xjf "$W/sherpa.tar.bz2" -C "$W/sherpa-both" --strip-components 1
  tar -xzf "$W/ort-headers.tgz" -C "$W/ort-headers"
  cp -R "$W/ort-headers/onnxruntime-osx-arm64-$ORT_HEADERS/"{include,LICENSE,ThirdPartyNotices.txt} "$W/ort/"
  lipo "$W/sherpa-both/lib/libonnxruntime.dylib" -thin x86_64 -output "$W/ort/lib/libonnxruntime.dylib"
  lipo "$W/sherpa-both/bin/sherpa-onnx-offline" -thin x86_64 -output "$W/sherpa/bin/sherpa-onnx-offline"
  chmod 755 "$W/sherpa/bin/sherpa-onnx-offline"
  cp "$W/ort/lib/libonnxruntime.dylib" "$W/sherpa/lib/"
}

# Pronunciation for voices in more languages.
stage_espeak() {
  source_of espeak-ng "$ESPEAK" "$ESPEAK_REF"
  cmake -S "$W/src/espeak-ng" -B "$W/build/espeak" "${MAC[@]}" -DBUILD_SHARED_LIBS=OFF -DENABLE_TESTS=OFF \
    -DUSE_ASYNC=OFF -DUSE_MBROLA=OFF -DUSE_LIBSONIC=OFF -DUSE_LIBPCAUDIO=OFF -DUSE_SPEECHPLAYER=OFF
  # The build makes espeak-ng-data with the program it just built.
  cmake --build "$W/build/espeak" -j "$JOBS"
}

stage_ortserver() {
  # What it reads the words in a picture with: PaddleOCR's models.
  if ! (cd "$W/ocr" 2>/dev/null && echo "$OCR_SHA256" | shasum -a 256 -c - >/dev/null); then
    mkdir -p "$W/ocr"
    curl -fsSL --retry 3 "https://registry.npmjs.org/@gutenye/ocr-models/-/ocr-models-$OCR_VERSION.tgz" |
      tar -xzf - -C "$W/ocr" --strip-components 2 package/assets
    (cd "$W/ocr" && echo "$OCR_SHA256" | shasum -a 256 -c -)
  fi
  source_of ort-server "$ORT_SERVER" "$ORT_SERVER_REF"
  if command -v rustup >/dev/null; then rustup target add x86_64-apple-darwin; fi
  MACOSX_DEPLOYMENT_TARGET=$MIN cmake -S "$W/src/ort-server" -B "$W/build/ort-server" "${MAC[@]}" \
    -DONNXRUNTIME_VERSION="$ORT_VERSION" -DFETCHCONTENT_SOURCE_DIR_ONNXRUNTIME="$W/ort"
  MACOSX_DEPLOYMENT_TARGET=$MIN cmake --build "$W/build/ort-server" -j "$JOBS" --target ort-server
}

# The voice: ExecuTorch with React Native ExecuTorch's Kokoro voices.
stage_speech() {
  source_of executorch-speech "$SPEECH" "$SPEECH_REF"
  local dir="$W/src/executorch-speech"
  git -C "$dir" submodule update -q --init --recursive --depth 1
  [ -d "$dir/node_modules/react-native" ] || npm --prefix "$dir" ci --ignore-scripts --no-audit --no-fund
  [ -x "$W/python/bin/python3" ] || python3 -m venv "$W/python"
  # torchgen is a folder inside PyTorch's own wheel; PyPI's package of that name is something else. PyTorch has no wheel
  # for Intel Macs any more, and this part is only Python, so the one for Apple silicon does for both.
  if ! "$W/python/bin/python3" -c 'import torchgen.model, yaml, jinja2' 2>/dev/null; then
    "$W/python/bin/python3" -m pip uninstall -q -y torchgen
    "$W/python/bin/python3" -m pip install -q pyyaml jinja2 typing_extensions
    "$W/python/bin/python3" -m pip download -q --no-deps --only-binary :all: --python-version 3.12 \
      --platform macosx_14_0_arm64 --platform macosx_11_0_arm64 -d "$W/torch" "$TORCH"
    unzip -q -o "$W"/torch/torch-*.whl 'torchgen/*' -d "$("$W/python/bin/python3" -c 'import site; print(site.getsitepackages()[0])')"
    "$W/python/bin/python3" -c 'import torchgen.model'
  fi
  mkdir -p "$W/build/speech/bin"
  cmake -S "$dir/native" -B "$W/build/speech" "${MAC[@]}" -DFLATCC_ALLOW_WERROR=OFF \
    -DPYTHON_EXECUTABLE="$W/python/bin/python3" -DEXECUTORCH_SPEECH_OUTPUT_DIRECTORY="$W/build/speech/bin"
  cmake --build "$W/build/speech" -j "$JOBS" --target executorch-speech
}

is_program() { file -b "$1" | grep -q Mach-O; }

stage_pack() {
  local stage="$W/stage" engine="$W/stage/engine" apple="$W/apple" name f lic
  rm -rf "$stage"; mkdir -p "$engine/bin"
  # The search and voice models and the licence texts are the Apple silicon pack's, checked by packs.json's hash.
  if [ ! -f "$apple/ready" ]; then
    rm -rf "$apple"; mkdir -p "$apple"
    read -r url sha < <(node -p "const p=require('$HERE/../packs.json').packs['darwin-arm64-metal']; p.url+' '+p.sha256")
    curl -fsSL --retry 3 -o "$W/apple.tar.zst" "$url"
    echo "$sha  $W/apple.tar.zst" | shasum -a 256 -c -
    zstd -dc "$W/apple.tar.zst" | tar -xf - -C "$apple" engine/models engine/licenses engine/engine.json
    touch "$apple/ready"
  fi
  cp -R "$apple/engine/models" "$apple/engine/licenses" "$engine/"

  cp "$(find "$W/build/lemonade" -name lemond -type f -perm -111 | head -1)" "$engine/lemond"
  rsync -a --exclude docs --exclude web-app "$W/build/lemonade/resources/" "$engine/resources/"
  cp "$W/src/lemonade/LICENSE" "$engine/licenses/lemonade.txt"
  # OGAI-E finds processor-only engines in folders that end in -cpu.
  for name in llama sd whisper; do
    mkdir "$engine/bin/$name-cpu"
    cp -R "$P/lib/"libggml*.dylib "$engine/bin/$name-cpu/"
    cp "$W/build/$name/bin/$name-server" "$engine/bin/$name-cpu/"
  done
  cp -R "$W/build/llama/bin/"lib{llama,mtmd}*.dylib "$engine/bin/llama-cpu/"
  cp -R "$W/build/sd/bin/"{sd-cli,libstable-diffusion*.dylib} "$engine/bin/sd-cpu/"
  find "$W/build/whisper" \( -name 'libwhisper*.dylib' -o -name 'libparakeet*.dylib' \) -exec cp -R {} "$engine/bin/whisper-cpu/" \;
  cp "$W/build/whisper/bin/whisper-cli" "$engine/bin/whisper-cpu/"
  mkdir -p "$engine/bin/ort-server/licenses" "$engine/bin/executorch-speech/licenses"
  cp "$(find "$W/build/ort-server" -name ort-server -type f -perm -111 | head -1)" "$engine/bin/ort-server/"
  cp "$W/build/ort-server/chips.json" "$engine/bin/ort-server/"
  cp -R "$W/ort/lib/"* "$engine/bin/ort-server/"
  mkdir "$engine/bin/ort-server/ocr"
  cp "$W/ocr/ch_PP-OCRv4_det_infer.onnx" "$engine/bin/ort-server/ocr/det.onnx"
  cp "$W/ocr/ch_PP-OCRv4_rec_infer.onnx" "$engine/bin/ort-server/ocr/rec.onnx"
  cp "$W/ocr/ppocr_keys_v1.txt" "$engine/bin/ort-server/ocr/dict.txt"
  cp "$HERE/licenses/PaddleOCR.txt" "$engine/bin/ort-server/ocr/LICENSE"
  cp "$W/src/ort-server/LICENSE" "$engine/bin/ort-server/licenses/ort-server.txt"
  cp -R "$W/src/ort-server/"{THIRD_PARTY_NOTICES.md,third_party_licenses} "$engine/bin/ort-server/licenses/"
  for name in LICENSE ThirdPartyNotices.txt; do cp "$W/ort/$name" "$engine/bin/ort-server/licenses/onnxruntime-$name"; done
  mkdir -p "$engine/bin/espeak-ng"
  cp "$W/build/espeak/src/espeak-ng" "$engine/bin/espeak-ng/"
  cp -R "$W/build/espeak/espeak-ng-data" "$engine/bin/espeak-ng/"
  bash "$HERE/espeak-license.sh" "$W/src/espeak-ng" > "$engine/licenses/espeak-ng.txt"
  cp -R "$W/sherpa" "$engine/bin/sherpa-onnx"
  cp "$W/sherpa-LICENSE" "$engine/bin/sherpa-onnx/LICENSE"
  cp "$W/ort/LICENSE" "$engine/bin/sherpa-onnx/LICENSE-onnxruntime"
  cp "$HERE/licenses/sherpa-onnx.txt" "$engine/bin/sherpa-onnx/LICENSES-built-in.txt"
  # Apple's own page reader comes for both chips; this pack takes the Intel half.
  MACOSX_DEPLOYMENT_TARGET="$MIN" bash "$HERE/build-apple-ocr.sh" "$engine"
  lipo "$engine/bin/apple-ocr/apple-ocr" -thin x86_64 -output "$W/apple-ocr"; mv "$W/apple-ocr" "$engine/bin/apple-ocr/"
  cp "$HERE/../LICENSE" "$engine/bin/apple-ocr/LICENSE"
  # Tells the people in a recording apart.
  MACOSX_DEPLOYMENT_TARGET="$MIN" CARGO_TARGET_DIR="$W/build/speaker" \
    bash "$HERE/build-speaker-diarize.sh" "$engine" x86_64-apple-darwin
  local speech="$W/src/executorch-speech"
  cp "$(find "$W/build/speech" -name executorch-speech -type f -perm -111 | head -1)" "$engine/bin/executorch-speech/"
  cp "$speech/generated/capabilities.json" "$engine/bin/executorch-speech/voices.json"
  local et="$speech/vendor/executorch" xnn="$speech/vendor/executorch/backends/xnnpack/third-party"
  for lic in "executorch:$et/LICENSE" "react-native-executorch:$speech/vendor/react-native-executorch/LICENSE" \
    "phonemis:$speech/vendor/phonemis/LICENSE" "flatcc:$et/third-party/flatcc/LICENSE" \
    "flatbuffers:$et/third-party/flatbuffers/LICENSE" "pthreadpool:$xnn/pthreadpool/LICENSE" \
    "cpuinfo:$xnn/cpuinfo/LICENSE" "FXdiv:$xnn/FXdiv/LICENSE" "FP16:$xnn/FP16/LICENSE" \
    "XNNPACK:$xnn/XNNPACK/LICENSE" "nlohmann-json:$et/third-party/json/LICENSE.MIT" \
    "cpp-httplib:$W/build/speech/_deps/httplib-src/LICENSE"; do
    cp "${lic#*:}" "$engine/bin/executorch-speech/licenses/${lic%%:*}.txt"
  done

  # Every program finds its libraries beside itself, is for Intel, and starts on macOS 13.
  local bad=0 rpath own archs min outside
  while IFS= read -r f; do
    is_program "$f" || continue
    case "$f" in */sherpa-onnx/bin/*) own=@loader_path/../lib ;; *) own=@loader_path ;; esac
    while IFS= read -r rpath; do
      [ "$rpath" = "$own" ] || install_name_tool -delete_rpath "$rpath" "$f"
    done < <(otool -l "$f" | awk '/cmd LC_RPATH/{r=1; next} r && $1 == "path" {print $2; r=0}' | sort -u)
    otool -l "$f" | grep -qF "path $own (" || install_name_tool -add_rpath "$own" "$f"
    case "$f" in */lemond) ;; *) strip -x "$f" 2>/dev/null || true ;; esac
    codesign -f -s - "$f" 2>/dev/null
    archs="$(lipo -archs "$f")"; [ "$archs" = x86_64 ] || { say "WRONG CHIP $f: $archs"; bad=1; }
    min="$(vtool -show-build "$f" | awk '/minos/{print $2; exit} /^ *version/{print $2; exit}')"
    [ "$(printf '%s\n%s\n' "$min" "$MIN" | sort -V | tail -1)" = "$MIN" ] || { say "NEEDS macOS $min: $f"; bad=1; }
    outside="$(otool -L "$f" | tail -n +2 | awk '{print $1}' | grep -vE '^(@rpath/|@loader_path/|/usr/lib/|/System/)' || true)"
    [ -z "$outside" ] || { say "OUTSIDE LIBRARY $f: $outside"; bad=1; }
    if strings -a "$f" | grep -qF "$HOME/"; then say "THIS MACHINE'S FOLDERS IN $f"; bad=1; fi
  done < <(find "$engine" -type f)
  [ $bad = 0 ]
  node "$HERE/check-licenses.mjs" "$engine"

  node -e '
    const fs = require("node:fs"); const [stage, apple, version] = process.argv.slice(1);
    const { models } = JSON.parse(fs.readFileSync(`${apple}/engine/engine.json`, "utf8"));
    const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
    write(`${stage}/engine/engine.json`, { backend: "cpu", models });
    write(`${stage}/engine.json`, { id: "ogai-cpu", version, minApp: "0.0.999", smokeTest: "engine/bin/llama-cpu/llama-server" });
  ' "$stage" "$apple" "$VERSION"

  # Started as Intel programs: on an Intel Mac directly, elsewhere under Rosetta.
  for f in lemond bin/llama-cpu/llama-server bin/sd-cpu/sd-cli; do
    arch -x86_64 "$engine/$f" --version >/dev/null || { say "DOES NOT START $f"; exit 1; }
  done
  for f in bin/whisper-cpu/whisper-cli bin/whisper-cpu/whisper-server; do
    arch -x86_64 "$engine/$f" --help >/dev/null 2>&1 || { say "DOES NOT START $f"; exit 1; }
  done

  # These load their libraries before they read an option, so an answer of any kind means they start.
  for f in ort-server/ort-server sherpa-onnx/bin/sherpa-onnx-offline; do
    case "$(arch -x86_64 "$engine/bin/$f" --help 2>&1 || true)" in *[Uu]sage*) ;; *) say "DOES NOT START $f"; exit 1 ;; esac
  done
  [ -n "$(echo hello | arch -x86_64 "$engine/bin/espeak-ng/espeak-ng" -q --ipa --sep=_ -b 1 -v en-us \
    --path="$engine/bin/espeak-ng" --stdin)" ] || { say 'NO SOUNDS from espeak-ng'; exit 1; }

  local out="$W/ogai-cpu-darwin-x64.tar.zst"
  # No ._ files with this Mac's extended attributes.
  (cd "$stage" && COPYFILE_DISABLE=1 tar --no-xattrs -cf - engine.json engine) | zstd -q -T0 -19 -f -o "$out"
  node -e '
    const fs = require("node:fs"); const [file, version] = process.argv.slice(1);
    const sha256 = require("node:child_process").execFileSync("shasum", ["-a", "256", file]).toString().split(" ")[0];
    console.log(JSON.stringify({ "darwin-x64-cpu": { id: "ogai-cpu", version, sha256, bytes: fs.statSync(file).size } }, null, 2));
  ' "$out" "$VERSION" | tee "$W/packs-entry.json"
}

for s in "${STAGES[@]}"; do
  say "$s: $(date +%T)"
  "stage_$s"
  say "$s done: $(date +%T)"
done
