#!/bin/sh
# Installs latexdiff (stand-alone version with Algorithm::Diff built in, as
# its Makefile builds latexdiff-so) to $1, default /usr/local/bin/latexdiff.
# Needs perl, wget or curl, tar, awk and sha256sum. Used by the Dockerfile and CI.
# LATEXDIFF_TARBALL: use this file instead of downloading (still checked).
set -eu

VERSION=1.3.4
SHA256=f56afb9863ee9d5abc411bb947c89bdbc07070a928a5420d86e40e351fa41b94
TARGET=${1:-/usr/local/bin/latexdiff}
URL="https://github.com/ftilmann/latexdiff/archive/refs/tags/$VERSION.tar.gz"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ -n "${LATEXDIFF_TARBALL:-}" ]; then
  # Downloaded beforehand, e.g. where the build has no direct internet access
  cp "$LATEXDIFF_TARBALL" "$work/latexdiff.tar.gz"
elif command -v curl >/dev/null 2>&1; then
  curl -fsSL -o "$work/latexdiff.tar.gz" "$URL"
else
  wget -q -O "$work/latexdiff.tar.gz" "$URL"
fi
echo "$SHA256  $work/latexdiff.tar.gz" | sha256sum -c -
# Only the two files needed; the archive also holds links that point outside it
tar -xzf "$work/latexdiff.tar.gz" -C "$work" \
  "latexdiff-$VERSION/latexdiff" "latexdiff-$VERSION/Algorithm-Diff-Block"
src="$work/latexdiff-$VERSION"
awk -v block="$src/Algorithm-Diff-Block" \
  '/use Algorithm::Diff qw\(traverse_sequences\);/ { while ((getline line < block) > 0) print line; next } { print }' \
  "$src/latexdiff" | grep -v '^###' > "$work/latexdiff-so"
install -m 755 "$work/latexdiff-so" "$TARGET"
"$TARGET" --version >/dev/null
