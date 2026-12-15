#!/usr/bin/env bash
# Builds the fonts the OGP Worker loads from R2 (fonts/ in the ogp-assets bucket):
#   - Noto Sans JP 500 / 700, subset to scripts/charset.py (Joyo + JIS X 0208 level 1/2 + kana +
#     symbols; --wide adds JIS X 0213 level 3/4)
#   - Barlow Condensed 500 / 600 / 700 (Latin, used as is)
#
#   apps/ogp/scripts/build-fonts.sh [--wide]
#
# Needs curl, shasum, python3 and uv (fontTools runs through `uv run --with fonttools`). Sources
# are google/fonts files pinned to a commit and checked by SHA-256 (both families: SIL OFL 1.1, see
# apps/ogp/fonts/). Output: apps/ogp/assets-dist/fonts/ (git-ignored); upload it with
# scripts/upload-assets.mjs. Nothing here runs at request time: the Worker never calls Google Fonts.
set -euo pipefail

cd "$(dirname "$0")/.."

FONTTOOLS="fonttools==4.69.1"
GF="https://raw.githubusercontent.com/google/fonts"
NOTO_REV="66a36c8c94b1a5d992ee4e7f392fccfe4945767c"
BARLOW_REV="cffbc424fcb5505f068e47bd9e0ee9c20e0d183b"
CACHE=".fonts-cache"
OUT="assets-dist/fonts"
WIDE=""
[[ "${1:-}" == "--wide" ]] && WIDE="--wide"

mkdir -p "$CACHE" "$OUT"

# fetch <url> <file> <sha256>
fetch() {
  if [[ ! -f "$2" ]]; then
    curl -fsSL --retry 2 -o "$2.part" "$1"
    mv "$2.part" "$2"
  fi
  local actual
  actual="$(shasum -a 256 "$2" | cut -d' ' -f1)"
  if [[ "$actual" != "$3" ]]; then
    echo "checksum mismatch for $2: $actual" >&2
    exit 1
  fi
}

fetch "$GF/$NOTO_REV/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf" "$CACHE/NotoSansJP-VF.ttf" \
  c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f
fetch "$GF/$BARLOW_REV/ofl/barlowcondensed/BarlowCondensed-Medium.ttf" "$OUT/BarlowCondensed-500.ttf" \
  262bd143292ce479ee0cd09a42b47ab173fca8e9c6eb5ed0b5c8a845bc371d17
fetch "$GF/$BARLOW_REV/ofl/barlowcondensed/BarlowCondensed-SemiBold.ttf" "$OUT/BarlowCondensed-600.ttf" \
  7b619d14bc2327509a9ef32b0890f709626f7ecc9ff61191c2a4314c5499d2d9
fetch "$GF/$BARLOW_REV/ofl/barlowcondensed/BarlowCondensed-Bold.ttf" "$OUT/BarlowCondensed-700.ttf" \
  e476562ec9c1e16cf16475895b511f08c804f438cc9a9f80a44ea50a0eeb5b65

python3 -I scripts/charset.py $WIDE > "$CACHE/charset.txt"
echo "Noto Sans JP subset: $(wc -l < "$CACHE/charset.txt" | tr -d ' ') code points"

for WEIGHT in 500 700; do
  uv run --quiet --with "$FONTTOOLS" fonttools varLib.instancer \
    "$CACHE/NotoSansJP-VF.ttf" "wght=$WEIGHT" --static -q -o "$CACHE/NotoSansJP-$WEIGHT.ttf"
  uv run --quiet --with "$FONTTOOLS" pyftsubset "$CACHE/NotoSansJP-$WEIGHT.ttf" \
    --unicodes-file="$CACHE/charset.txt" \
    --layout-features="ccmp,locl,kern,palt,liga" \
    --no-hinting \
    --name-IDs="*" \
    --output-file="$OUT/NotoSansJP-$WEIGHT-subset.ttf"
done
cp fonts/OFL-*.txt "$OUT/"
ls -l "$OUT"
