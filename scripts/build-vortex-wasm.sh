#!/usr/bin/env bash
# Builds the official Vortex WASM reader (vortex-data/vortex, crate vortex-web/crate)
# from a pinned release tag and places the wasm-bindgen output in public/vendor/vortex.
#
# Requirements: git, rustup (the toolchain pinned by the Vortex repo is installed
# automatically), wasm-pack.
set -euo pipefail

VORTEX_TAG="${VORTEX_TAG:-0.96.0}"
# Commit the tag must resolve to. Protects against a moved/re-pointed tag.
VORTEX_COMMIT="${VORTEX_COMMIT:-}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/public/vendor/vortex"
WORK="${VORTEX_WORKDIR:-$ROOT/.vortex-build}"

if [[ -d "$WORK/vortex/.git" ]]; then
  git -C "$WORK/vortex" fetch --depth 1 origin "refs/tags/$VORTEX_TAG:refs/tags/$VORTEX_TAG"
  git -C "$WORK/vortex" checkout --quiet "tags/$VORTEX_TAG"
else
  mkdir -p "$WORK"
  git clone --quiet --depth 1 --branch "$VORTEX_TAG" https://github.com/vortex-data/vortex.git "$WORK/vortex"
fi

HEAD_COMMIT="$(git -C "$WORK/vortex" rev-parse HEAD)"
echo "Vortex $VORTEX_TAG -> $HEAD_COMMIT"
if [[ -n "$VORTEX_COMMIT" && "$HEAD_COMMIT" != "$VORTEX_COMMIT" ]]; then
  echo "::error::Vortex tag $VORTEX_TAG resolved to $HEAD_COMMIT, expected $VORTEX_COMMIT" >&2
  exit 1
fi

cd "$WORK/vortex"
# rust-toolchain.toml in the repo pins the exact compiler version.
rustup toolchain install   # installs the version pinned by rust-toolchain.toml
rustup target add wasm32-unknown-unknown

rm -rf "$OUT"
wasm-pack build vortex-web/crate \
  --profile wasm_release \
  --target web \
  --no-typescript \
  --no-pack \
  --out-dir "$OUT" \
  --out-name vortex_web

rm -f "$OUT/.gitignore" "$OUT/package.json" "$OUT/README.md"
printf '%s\n' "$VORTEX_TAG" "$HEAD_COMMIT" > "$OUT/VERSION"
ls -la "$OUT"
