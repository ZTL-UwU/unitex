#!/bin/sh
# Builds the LaTeX engine for browsers from pinned sources: LuaHBTeX of TeX Live
# 2026 with our patch, and the core of realtime-tex from our fork. The same sources
# give the same bytes on every computer. README.md says more.
#
#     sh tooling/rtex/build.sh <empty folder outside the repository>
#
# README.md says what it needs. Set TEXLIVE_SOURCE and RTEX_SOURCE to the archives
# if you have them already, as in the source that is published with the engine.
set -eu
# Nobody's own settings, which could change what is built.
export LC_ALL=C TZ=UTC GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
umask 022

version=0.0.11-unitex.6
texlive="texlive-20260301-source.tar.xz"
texlive_url=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/$texlive
# From the .sha512 file beside it, whose signature by TeX Live was checked.
texlive_sha512=c2ea189fee82475e3013e5e6d7bdbbeef80fe33d3636b99b35bf7c8d0ff06b48dcc54d12f4c3959a0fc9e24b80f9c4878a417d4b55ef4880ff238aefbcf189a3
# Our fork. Its branch and tag are only for people: the commit is what counts.
rtex_url=https://github.com/ZTL-UwU/realtime-tex
rtex_commit=1d21be0c25e7a7313dc0e0b1ae3ccf08b12ba3a0
# Of the archive that git makes from that commit.
rtex_sha256=1b25000d58fdf46e01896c77743cb67b54fa4f9e7372a3cce85fd2280ec85404
rust_version=1.94.1
rust_std_url=https://static.rust-lang.org/dist/rust-std-$rust_version-wasm32-wasip1.tar.xz
rust_std_sha256=3d5073709bca32de85852e52c24e85e93574af59ddcc7fc7c56132de6c07a3cf
emscripten=emscripten/emsdk:7.0.5@sha256:a6f0feee5de8397aeec44ca9c01010e04b51dab9e78ac913db5f7a58750e99da
rust=rust:1.94.1-slim-bookworm@sha256:f845b308e3104231c98dba2dab952ebd54e35cd6ab8ef4a230ecb38e2315f20c

recipe=$(cd "$(dirname "$0")" && pwd)
[ $# = 1 ] || { echo "Name an empty folder outside the repository" >&2; exit 1; }
mkdir -p "$1"
work=$(cd "$1" && pwd)
[ -z "$(ls -A "$work")" ] || { echo "$work is not empty" >&2; exit 1; }

# The containers see only the work folder and this one, and act as you. The shell
# handles a signal at once only while it waits for something in the background.
within() {
  image=$1 network=$2 name=$3
  shift 3
  docker run --rm --name "$name" --network "$network" \
    --user "$(id -u):$(id -g)" --env HOME=/tmp --env VERSION=$version \
    --env TEXLIVE=$texlive --env RTEX_COMMIT=$rtex_commit \
    --volume "$work:/work" --volume "$recipe:/recipe:ro" "$image" "$@" &
  step=$!
  wait $step
}
id=unitex-rtex-$$
step='' core=''
stop() {
  status=$?
  trap - EXIT INT TERM
  # Until they have ended, because a container may only come after a while.
  for each in $step $core; do
    while kill -0 "$each" 2>/dev/null; do
      docker rm --force $id-engine $id-core >/dev/null 2>&1 || true
      sleep 1
    done
  done
  exit $status
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Copies an archive that you have, or downloads it, and compares its checksum.
get() {
  name=$1 url=$2 sum=$3 own=$4
  if [ "$own" ]; then
    cp "$own" "$work/sources/$name"
  else
    curl -fsSL --retry 3 -o "$work/sources/$name" "$url"
  fi
  echo "$sum  $work/sources/$name" | "sha${5}sum" --check --quiet
}

echo "Fetching the sources"
mkdir "$work/sources" "$work/texlive" "$work/rtex" "$work/rust-std"
get $texlive "$texlive_url" $texlive_sha512 "${TEXLIVE_SOURCE:-}" 512
tar -xJf "$work/sources/$texlive" -C "$work/texlive" --strip-components=1 --no-same-owner
patch --silent --strip=1 --directory="$work/texlive" <"$recipe/luatex.patch"

get rust-std.tar.xz "$rust_std_url" $rust_std_sha256 "" 256
tar -xJf "$work/sources/rust-std.tar.xz" -C "$work/rust-std" --strip-components=2 --no-same-owner \
  rust-std-$rust_version-wasm32-wasip1/rust-std-wasm32-wasip1

if [ "${RTEX_SOURCE:-}" ]; then
  cp "$RTEX_SOURCE" "$work/sources/realtime-tex.tar"
else
  git init --quiet --bare "$work/rtex.git"
  git -C "$work/rtex.git" fetch --quiet --depth 1 "$rtex_url" "$rtex_commit"
  git -C "$work/rtex.git" archive --format=tar --prefix=realtime-tex/ "$rtex_commit" \
    >"$work/sources/realtime-tex.tar"
fi
echo "$rtex_sha256  $work/sources/realtime-tex.tar" | sha256sum --check --quiet
tar -xf "$work/sources/realtime-tex.tar" -C "$work/rtex" --strip-components=1 --no-same-owner
within "$rust" bridge $id-core sh /recipe/core.sh fetch

# The two do not need each other.
within "$rust" none $id-core sh /recipe/core.sh build >"$work/core.log" 2>&1 &
core=$!
within "$emscripten" none $id-engine sh /recipe/engine.sh
wait $core || { tail -n 60 "$work/core.log"; exit 1; }
# The optional LuaLaTeX dump uses the same verified bundle reader as the
# app's format generator. Include both modules for source-archive rebuilds.
mkdir "$work/texlive-tools"
cp "$recipe/../texlive/engine.mjs" "$recipe/../texlive/lookup.mjs" "$work/texlive-tools/"
within "$emscripten" none $id-engine sh /recipe/pack.sh
within "$emscripten" none $id-engine node /recipe/smoke.mjs /work/out

within "$emscripten" none $id-engine node /recipe/test/smoke.mjs /work/out
if [ "${TEXLIVE_BUNDLE:-}" ]; then
  node "$recipe/test/format.mjs" "$work/out" "$TEXLIVE_BUNDLE"
  (cd "$work/out" && sha256sum --check "$recipe/format-checksum.txt")
fi

echo "Comparing with tooling/rtex/checksums.txt"
cd "$work/out"
sha256sum --check "$recipe/checksums.txt" || {
  echo "This is another engine. Its checksums:" >&2
  sha256sum host.wasm host.mjs live.wasm live.mjs core.wasm hash.wasm "rtex-engine-$version.tgz"
  exit 1
}
