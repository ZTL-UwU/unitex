#!/bin/sh
# Linux x86-64. Only files in a private WASI store are visible to the program.
set -eu
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
sdk=wasi-sdk-27.0-x86_64-linux
tex=texlive-20260301-source
if [ -z "${TEXLIVE_SOURCE:-}" ]; then
  curl -fsSLO "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/$tex.tar.xz"
  TEXLIVE_SOURCE=$tex.tar.xz
fi
if [ -z "${WASI_ARCHIVE:-}" ]; then
  curl -fsSLO "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-27/$sdk.tar.gz"
  WASI_ARCHIVE=$sdk.tar.gz
fi
echo "c2ea189fee82475e3013e5e6d7bdbbeef80fe33d3636b99b35bf7c8d0ff06b48dcc54d12f4c3959a0fc9e24b80f9c4878a417d4b55ef4880ff238aefbcf189a3  $TEXLIVE_SOURCE" | sha512sum -c -
echo "b7d4d944c88503e4f21d84af07ac293e3440b1b6210bfd7fe78e0afd92c23bc2  $WASI_ARCHIVE" | sha256sum -c -
tar xzf "$WASI_ARCHIVE"
tar xJf "$TEXLIVE_SOURCE" "$tex/texk/makeindexk"
cd "$tex/texk/makeindexk"
"$work/$sdk/bin/clang" -I"$here" -O2 -Wl,--strip-all,--max-memory=134217728 \
  -o makeindex.wasm mkind.c scanid.c scanst.c sortid.c genind.c qsort.c
echo "93c9eb780ff0d11108684e6c51d63366ec918dc6edcb452271add98272432b03  makeindex.wasm" | sha256sum -c -
cp makeindex.wasm "$here/"
