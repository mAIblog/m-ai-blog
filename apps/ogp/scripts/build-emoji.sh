#!/usr/bin/env bash
# Extracts the Twemoji SVGs (jdecked/twemoji, graphics CC-BY 4.0) that the OGP Worker loads from
# R2 (emoji/<code points>.svg in the ogp-assets bucket). The release tarball is pinned and checked
# by SHA-256; output: apps/ogp/assets-dist/emoji/ (git-ignored). Upload with upload-assets.mjs.
set -euo pipefail

cd "$(dirname "$0")/.."

TAG="17.0.3"
SHA256="a0855654b633045ae2337537e77f1bb4361162f7fcd910e613eaab1d6d9c5fca"
CACHE=".fonts-cache"
OUT="assets-dist/emoji"
TARBALL="$CACHE/twemoji-$TAG.tar.gz"

mkdir -p "$CACHE" "$OUT"
if [[ ! -f "$TARBALL" ]]; then
  curl -fsSL --retry 2 -o "$TARBALL.part" "https://github.com/jdecked/twemoji/archive/refs/tags/v$TAG.tar.gz"
  mv "$TARBALL.part" "$TARBALL"
fi
ACTUAL="$(shasum -a 256 "$TARBALL" | cut -d' ' -f1)"
if [[ "$ACTUAL" != "$SHA256" ]]; then
  echo "checksum mismatch for $TARBALL: $ACTUAL" >&2
  exit 1
fi

tar -xzf "$TARBALL" -C "$OUT" --strip-components=3 "twemoji-$TAG/assets/svg"
tar -xzf "$TARBALL" -C "$OUT" --strip-components=1 "twemoji-$TAG/LICENSE-GRAPHICS"
echo "emoji: $(find "$OUT" -name '*.svg' | wc -l | tr -d ' ') SVGs in $OUT"
