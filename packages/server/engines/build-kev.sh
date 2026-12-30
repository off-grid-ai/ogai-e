#!/usr/bin/env bash
# Kev's Python with everything Kev needs: PyTorch with CUDA on Linux and Windows, MLX on a Mac. Run it on the system it
# is for (on Windows, in Git's bash).
#
#   packages/server/engines/build-kev.sh <engine folder>
#
# Leaves <engine folder>/bin/kev-runtime, 6 GB with CUDA. An NVIDIA pack carries it. For a Mac it is published as an
# archive of its own, which kev/runtimes.json names: `tar -czf <version>.tar.gz -C <engine folder>/bin kev-runtime`.
set -euo pipefail
[ $# = 1 ] || { sed -n '2,9p' "${BASH_SOURCE[0]}" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$1/bin"; OUT="$(cd "$1/bin" && pwd)/kev-runtime"
KEV='kev[serve] @ git+https://github.com/jaredpalmer/kev.git@6b719c3c3f367295f6ef336f4f751cf5ff970abc'
TORCH=torch==2.8.0+cu128
# MLX's builds for macOS 14, whichever macOS this runs on.
WHEELS=https://files.pythonhosted.org/packages
MLX="ff1d7be54758ea3a875b8fe54eff13bed17ad9566505e301f5d7851bf869680f 69/b0/e726ce51e1b445e4ed08c2d0e036a01c7532f4d1a856328da546a6f883bd/mlx-0.32.4-cp312-cp312-macosx_14_0_arm64.whl
8019b2db622599267d66cc168b2f0dbf5af929790a6c3b3913e00eabc42a7947 77/24/7e5b7ed5d28abacab4577c7a8dd1fca6e9058504f5f95ae4333c09420e2e/mlx_metal-0.32.4-py3-none-macosx_14_0_arm64.whl"
PYTHONS=https://github.com/astral-sh/python-build-standalone/releases/download/20261013
PYTHON=python/bin/python3
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) KIND=x86_64-unknown-linux-gnu SHA=178d3d83b6e8e99285a65d3fce9c16b87952cc5efdb4d1a0e3ff3be18ff0fc9c ;;
  Darwin-arm64) KIND=aarch64-apple-darwin SHA=9866e11cf2ae9caa1e671383786f248859a52dd8bfb702fb4c0dc2c65f1d36de TORCH= ;;
  MINGW*-x86_64 | MSYS*-x86_64)
    KIND=x86_64-pc-windows-msvc SHA=7a2aef48e5ee569e310b29b32681debbc5d888e92790d85331a47736c6b06aad
    PYTHON=python/python.exe
    ;;
  *) echo "Kev does not run on $(uname -s) $(uname -m)" >&2; exit 2 ;;
esac

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
fetched() { # <sha256> <address> <file>
  curl -fsSL --retry 3 -o "$3" "$2"
  [ "$(sha256 "$3")" = "$1" ] || { echo "CHANGED: $2" >&2; exit 1; }
}
fetched "$SHA" "$PYTHONS/cpython-3.12.15%2B20261013-$KIND-install_only_stripped.tar.gz" "$WORK/python.tar.gz"
rm -rf "$OUT"; mkdir -p "$OUT"
tar -xzf "$WORK/python.tar.gz" -C "$OUT"
PYTHON="$OUT/$PYTHON"

pip() { "$PYTHON" -m pip install --no-cache-dir --disable-pip-version-check "$@"; }
if [ -n "$TORCH" ]; then
  pip "$TORCH" --index-url https://download.pytorch.org/whl/cu128
  pip "$TORCH" "$KEV"
  CHECK='import kev, torch, uvicorn; assert torch.version.cuda'
else
  pip "$KEV"
  while read -r sum file; do
    fetched "$sum" "$WHEELS/$file" "$WORK/$(basename "$file")"
    pip --force-reinstall --no-deps "$WORK/$(basename "$file")"
  done <<< "$MLX"
  CHECK='import kev, mlx_lm, torch, uvicorn'
fi

# Only for building other things with PyTorch: tens of thousands of files to sign.
SITE="$("$PYTHON" -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])' | tr -d '\r' | tr '\\' /)"
rm -rf "$SITE/torch/include" "$SITE/torch/share/cmake"
find "$OUT" -type d \( -name __pycache__ -o -name tests -o -name test \) -prune -exec rm -rf {} +
export PYTHONDONTWRITEBYTECODE=1
"$PYTHON" -c "$CHECK"
"$PYTHON" "$HERE/../kev/kev-server.py" --help >/dev/null
cat "$SITE"/kev-*.dist-info/licenses/LICENSE > "$OUT/LICENSE"
printf '\nEvery other Python package here has its licence in its own .dist-info folder, and Python its own in python/.\n' \
  >> "$OUT/LICENSE"
