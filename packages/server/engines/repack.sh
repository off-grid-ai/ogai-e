#!/usr/bin/env bash
# A new version of a published engine pack with parts added or replaced, without building the rest again.
#
#   packages/server/engines/repack.sh <work dir> <packs.json key> <new version> <folder> [folder ...]
#
# Each folder is laid over the pack's engine/ folder (build-speech-tools.sh leaves one per platform). A program folder
# it brings, such as bin/ort-server, replaces the pack's whole folder of that name, so nothing old stays behind. What it
# has under beside/ is added to the folders already there.
# AS=<platform>-<arch>-<chip> makes a pack that isn't published yet out of the one named, such as win32-x64-cuda out of
# win32-x64-vulkan.
# Leaves <work dir>/<archive name> and prints its packs.json entry. The published pack is downloaded once, or put
# <work dir>/<version>-<archive name> there yourself; packs.json's hash is checked either way.
set -euo pipefail
[ $# -ge 4 ] || { sed -n '2,13p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"; W="$(cd "$1" && pwd)"; KEY="$2" VERSION="$3"; shift 3
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

read -r ID URL SHA OLD < <(node -p "
  const p = require('$HERE/../packs.json').packs['$KEY'];
  if (!p) throw new Error('packs.json has no $KEY'); [p.id, p.url, p.sha256, p.version].join(' ')")
NAME="$(basename "$URL")"; FROM="$W/$OLD-$NAME"; CHIP=
if [ -n "${AS:-}" ]; then
  KEY="$AS"; CHIP="${AS##*-}"; ID="ogai-$CHIP"; system="${AS%-*}"; NAME="$ID-${system/win32/win}.tar.zst"
fi
[ -n "$CHIP" ] || [ "$VERSION" != "$OLD" ] || { echo "$VERSION is published already: give the new pack its own version" >&2; exit 1; }
[ -f "$FROM" ] || { curl -fsSL --retry 3 -o "$FROM.partial" "$URL"; mv "$FROM.partial" "$FROM"; }
[ "$(sha256 "$FROM")" = "$SHA" ] || { echo "WRONG FILE $FROM" >&2; exit 1; }

S="$W/$KEY"; rm -rf "$S"; mkdir -p "$S"
zstd -dc "$FROM" | tar -xf - -C "$S"
for add in "$@"; do
  for tool in "$add"/bin/*/; do [ ! -d "$tool" ] || rm -rf "$S/engine/bin/$(basename "$tool")"; done
  cp -R "$add/." "$S/engine/"
  # Now that every program folder is in place.
  [ ! -d "$S/engine/beside" ] || { cp -R "$S/engine/beside/." "$S/engine/"; rm -rf "$S/engine/beside"; }
done
# LiteRT loads the DirectX compiler only from its own folder, and ONNX Runtime's package is where the pack has it from.
case "$KEY" in win32-*) cp "$S"/engine/bin/ort-server/{dxcompiler,dxil}.dll "$S/engine/bin/litert-server/" ;; esac
node "$HERE/check-licenses.mjs" "$S/engine"
node -e '
  const fs = require("node:fs"); const [file, version] = process.argv.slice(1);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version }, null, 2) + "\n");
' "$S/engine.json" "$VERSION"
if [ -n "$CHIP" ]; then node -e '
  const fs = require("node:fs"); const [dir, id, chip] = process.argv.slice(1);
  const edit = (file, change) => fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, "utf8"))), null, 2) + "\n");
  edit(`${dir}/engine/engine.json`, engine => ({ ...engine, backend: chip }));
  edit(`${dir}/engine.json`, ({ requires, skipOn, ...pack }) => {
    const nvidia = chip === "cuda";
    const smokeTest = pack.smokeTest.replace(/bin\/llama[^/]*/, nvidia ? "bin/llama-cuda" : chip === "cpu" ? "bin/llama-cpu" : "bin/llama");
    return { ...pack, id, smokeTest, ...(nvidia ? { requires: "nvidia" } : skipOn ? { skipOn } : {}) };
  });
' "$S" "$ID" "$CHIP"; fi

NPU=; case "$KEY" in win32-x64-*) node "$HERE/check-intel-npu.mjs" "$S/engine"; NPU=', intelNpu: true' ;; esac
case "$KEY" in win32-*) node "$HERE/check-windows-dlls.mjs" "$S/engine"; node "$HERE/sign-windows.mjs" "$S/engine" ;; esac

if [ "$(uname -s)" = Darwin ]; then PLAIN=(--no-xattrs); else PLAIN=(--owner=0 --group=0 --sort=name); fi
(cd "$S" && COPYFILE_DISABLE=1 tar "${PLAIN[@]}" -cf - engine engine.json) | zstd -q -T0 -12 -f -o "$W/$NAME"
# GitHub takes files up to 2 GiB.
BYTES="$(wc -c < "$W/$NAME" | tr -d ' ')"; [ "$BYTES" -lt 2147483648 ] || { echo "$NAME is over 2 GiB" >&2; exit 1; }
node -p "JSON.stringify({ '$KEY': { id: '$ID', version: '$VERSION', sha256: '$(sha256 "$W/$NAME")', bytes: $BYTES$NPU } }, null, 2)"
