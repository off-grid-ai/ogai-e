#!/usr/bin/env bash
# Prints the licence file a pack carries for eSpeak NG: which source it was built from, then every licence in it.
#
#   packages/server/engines/espeak-license.sh <espeak-ng source folder>
set -euo pipefail
S="$1"; REF="$(git -C "$S" rev-parse HEAD)"
[ -z "$(git -C "$S" status --porcelain --untracked-files=no)" ] ||
  { echo "eSpeak NG's source was changed: publish the changed source, and link to it here" >&2; exit 1; }
VERSION="$(sed -n 's/^project(espeak-ng VERSION \([0-9.]*\).*/\1/p' "$S/CMakeLists.txt" | head -1)"
if [ -z "$VERSION" ]; then VERSION="$(sed -nE 's/^[[:space:]]*VERSION ([0-9.]+).*/\1/p' "$S/CMakeLists.txt" | head -1)"; fi
[ -n "$VERSION" ] || { echo 'no version in eSpeak NG' >&2; exit 1; }
cat <<TEXT
eSpeak NG $VERSION, in bin/espeak-ng. It is free software under the GNU General Public License, version 3 or later.

Built from this source, with no changes:
  https://github.com/espeak-ng/espeak-ng/tree/$REF
  https://github.com/espeak-ng/espeak-ng/archive/$REF.tar.gz

It is a separate program. OGAI-E starts it and reads what it prints; no part of it is linked into anything else here.
TEXT
for f in COPYING COPYING.APACHE COPYING.BSD2 COPYING.UCD; do
  printf '\n\n==================== %s ====================\n\n' "$f"; cat "$S/$f"
done
