#!/usr/bin/env bash
# The program that reads pages with Apple's Vision, for a Mac's engine pack. Run it on a Mac with Xcode's tools.
#
#   packages/server/engines/build-apple-ocr.sh <engine folder>
#
# Leaves <engine folder>/bin/apple-ocr/apple-ocr, for Apple silicon and Intel in one file.
set -euo pipefail
[ $# = 1 ] || { sed -n '2,6p' "${BASH_SOURCE[0]}" >&2; exit 2; }
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/apple-ocr/apple-ocr.swift"
OUT="$1/bin/apple-ocr"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos${MACOSX_DEPLOYMENT_TARGET:-13.0}" "$SOURCE" -o "$WORK/$arch" \
    -framework Vision -framework AppKit -framework PDFKit
done
lipo -create "$WORK/arm64" "$WORK/x86_64" -output "$OUT/apple-ocr"
chmod 755 "$OUT/apple-ocr"
