#!/usr/bin/env bash
# Builds QuickJS-ng (the tag CMakeLists.txt pins) on the host and runs router_host_test.c against the real bundle.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tag="$(grep -oE 'GIT_TAG v[0-9.]+' "$here/ogaie/src/main/cpp/CMakeLists.txt" | cut -d' ' -f2)"
work="$(mktemp -d)"
git -c advice.detachedHead=false clone -q --depth 1 -b "$tag" https://github.com/quickjs-ng/quickjs.git "$work/quickjs"
q="$work/quickjs"
cc -O1 -w -D_GNU_SOURCE -I"$q" "$here/ogaie/src/test/native/router_host_test.c" \
  "$q/quickjs.c" "$q/libregexp.c" "$q/libunicode.c" "$q/cutils.c" "$q/xsum.c" -lm -lpthread -o "$work/router_host_test"
"$work/router_host_test" "$here/ogaie/src/main/assets/ogai-router.js"
