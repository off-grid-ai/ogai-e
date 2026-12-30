#!/usr/bin/env bash
# A new version of a published engine pack with parts added or replaced, without building the rest again.
#
#   packages/server/engines/repack.sh <work dir> <packs.json key> <new version> <folder> [folder ...]
#
# Each folder is laid over the pack's engine/ folder (build-speech-tools.sh leaves one per platform). A program folder
# it brings, such as bin/ort-server, replaces the pack's whole folder of that name, so nothing old stays behind.
# Leaves <work dir>/<archive name> and prints its packs.json entry. The published pack is downloaded once, or put
# <work dir>/<version>-<archive name> there yourself; packs.json's hash is checked either way.
set -euo pipefail
[ $# -ge 4 ] || { sed -n '2,10p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1"; W="$(cd "$1" && pwd)"; KEY="$2" VERSION="$3"; shift 3
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

read -r ID URL SHA OLD < <(node -p "
  const p = require('$HERE/../packs.json').packs['$KEY'];
  if (!p) throw new Error('packs.json has no $KEY'); [p.id, p.url, p.sha256, p.version].join(' ')")
NAME="$(basename "$URL")"; FROM="$W/$OLD-$NAME"
[ "$VERSION" != "$OLD" ] || { echo "$VERSION is published already: give the new pack its own version" >&2; exit 1; }
[ -f "$FROM" ] || { curl -fsSL --retry 3 -o "$FROM.partial" "$URL"; mv "$FROM.partial" "$FROM"; }
[ "$(sha256 "$FROM")" = "$SHA" ] || { echo "WRONG FILE $FROM" >&2; exit 1; }

S="$W/$KEY"; rm -rf "$S"; mkdir -p "$S"
zstd -dc "$FROM" | tar -xf - -C "$S"
for add in "$@"; do
  for tool in "$add"/bin/*/; do [ ! -d "$tool" ] || rm -rf "$S/engine/bin/$(basename "$tool")"; done
  cp -R "$add/." "$S/engine/"
done
node -e '
  const fs = require("node:fs"); const [file, version] = process.argv.slice(1);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version }, null, 2) + "\n");
' "$S/engine.json" "$VERSION"

if [ "$(uname -s)" = Darwin ]; then PLAIN=(--no-xattrs); else PLAIN=(--owner=0 --group=0 --sort=name); fi
(cd "$S" && COPYFILE_DISABLE=1 tar "${PLAIN[@]}" -cf - engine engine.json) | zstd -q -T0 -12 -f -o "$W/$NAME"
# GitHub takes files up to 2 GiB.
BYTES="$(wc -c < "$W/$NAME" | tr -d ' ')"; [ "$BYTES" -lt 2147483648 ] || { echo "$NAME is over 2 GiB" >&2; exit 1; }
node -p "JSON.stringify({ '$KEY': { id: '$ID', version: '$VERSION', sha256: '$(sha256 "$W/$NAME")', bytes: $BYTES } }, null, 2)"
