#!/bin/sh
# Builds the LaTeX engine for browsers from pinned sources: LuaHBTeX of TeX Live
# 2026 and the core of realtime-tex, both with our patches. The same sources give
# the same bytes on every computer. README.md says more.
#
#     sh tooling/rtex/build.sh <empty folder outside the repository>
#
# Needs Linux on x86-64, Docker, curl, git and about 5 GB. Set TEXLIVE_SOURCE to
# the archive if you have it already.
set -eu

version=0.0.11-unitex.1
texlive="texlive-20260301-source.tar.xz"
texlive_url=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/$texlive
# From the .sha512 file beside it, whose signature by TeX Live was checked.
texlive_sha512=c2ea189fee82475e3013e5e6d7bdbbeef80fe33d3636b99b35bf7c8d0ff06b48dcc54d12f4c3959a0fc9e24b80f9c4878a417d4b55ef4880ff238aefbcf189a3
rtex_url=https://github.com/HenryXiaoYang/realtime-tex
rtex_commit=5837ebc0f656d0d3e9530d8e1e4e35d6bf4800c7
emscripten=emscripten/emsdk:7.0.5@sha256:a6f0feee5de8397aeec44ca9c01010e04b51dab9e78ac913db5f7a58750e99da
rust=rust:1.94.1-slim-bookworm@sha256:f845b308e3104231c98dba2dab952ebd54e35cd6ab8ef4a230ecb38e2315f20c

recipe=$(cd "$(dirname "$0")" && pwd)
[ $# = 1 ] || { echo "Name an empty folder outside the repository" >&2; exit 1; }
mkdir -p "$1"
work=$(cd "$1" && pwd)
[ -z "$(ls -A "$work")" ] || { echo "$work is not empty" >&2; exit 1; }

# The containers see only the work folder and this one, and act as you.
within() {
  image=$1 network=$2
  shift 2
  docker run --rm --network "$network" --user "$(id -u):$(id -g)" \
    --env HOME=/tmp --env VERSION=$version --env TEXLIVE=$texlive \
    --env RTEX_COMMIT=$rtex_commit --volume "$work:/work" \
    --volume "$recipe:/recipe:ro" "$image" "$@"
}

echo "Fetching the sources"
mkdir "$work/sources" "$work/texlive" "$work/rtex"
if [ "${TEXLIVE_SOURCE:-}" ]; then
  cp "$TEXLIVE_SOURCE" "$work/sources/$texlive"
else
  curl -fsSL --retry 3 -o "$work/sources/$texlive" "$texlive_url"
fi
echo "$texlive_sha512  $work/sources/$texlive" | sha512sum --check --quiet
tar -xJf "$work/sources/$texlive" -C "$work/texlive" --strip-components=1 --no-same-owner
patch --silent --strip=1 --directory="$work/texlive" <"$recipe/luatex.patch"

git -C "$work/rtex" init --quiet
git -C "$work/rtex" fetch --quiet --depth 1 "$rtex_url" "$rtex_commit"
git -C "$work/rtex" checkout --quiet FETCH_HEAD
git -C "$work/rtex" archive --format=tar --prefix=realtime-tex/ HEAD >"$work/sources/realtime-tex.tar"
git -C "$work/rtex" apply "$recipe/rtex.patch"

# The two do not need each other.
within "$rust" bridge sh /recipe/core.sh >"$work/core.log" 2>&1 &
core=$!
within "$emscripten" none sh /recipe/engine.sh
wait $core || { tail -n 60 "$work/core.log"; exit 1; }
within "$emscripten" none sh /recipe/pack.sh
within "$emscripten" none node /recipe/smoke.mjs /work/out

echo "Comparing with tooling/rtex/checksums.txt"
cd "$work/out"
sha256sum --check "$recipe/checksums.txt" || {
  echo "This is another engine. Its checksums:" >&2
  sha256sum host.wasm host.mjs core.wasm hash.wasm "rtex-engine-$version.tgz"
  exit 1
}
