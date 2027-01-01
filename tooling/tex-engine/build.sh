#!/bin/sh
# Builds unitex's TeX engine for browsers from pinned sources: LuaHBTeX of TeX Live
# 2026 with our patch. The same sources give the same bytes on every computer.
#
#     sh tooling/tex-engine/build.sh <empty folder outside the repository>
#
# README.md says what it needs. Set TEXLIVE_SOURCE to the archive if you have it
# already, as in the source that is published with the engine. Set TEXLIVE_BUNDLE to
# a folder with our TeX Live files to make the format of LuaLaTeX too.
set -eu
# Nobody's own settings, which could change what is built.
export LC_ALL=C TZ=UTC
umask 022

version=0.5.0
texlive="texlive-20260301-source.tar.xz"
texlive_url=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/$texlive
# From the .sha512 file beside it, whose signature by TeX Live was checked.
texlive_sha512=c2ea189fee82475e3013e5e6d7bdbbeef80fe33d3636b99b35bf7c8d0ff06b48dcc54d12f4c3959a0fc9e24b80f9c4878a417d4b55ef4880ff238aefbcf189a3
emscripten=emscripten/emsdk:7.0.5@sha256:a6f0feee5de8397aeec44ca9c01010e04b51dab9e78ac913db5f7a58750e99da

recipe=$(cd "$(dirname "$0")" && pwd)
[ $# = 1 ] || { echo "Name an empty folder outside the repository" >&2; exit 1; }
mkdir -p "$1"
work=$(cd "$1" && pwd)
[ -z "$(ls -A "$work")" ] || { echo "$work is not empty" >&2; exit 1; }

# The container sees only the work folder and this one, has no network, and acts as
# you. The shell handles a signal at once only while it waits for something in the
# background.
container=unitex-tex-engine-$$
step=''
within() {
  docker run --rm --name $container --network none \
    --user "$(id -u):$(id -g)" --env HOME=/tmp --env VERSION=$version \
    --env TEXLIVE=$texlive \
    --volume "$work:/work" --volume "$recipe:/recipe:ro" $emscripten "$@" &
  step=$!
  wait $step
}
stop() {
  status=$?
  trap - EXIT INT TERM
  # Until it has ended, because the container may only come after a while.
  while [ "$step" ] && kill -0 "$step" 2>/dev/null; do
    docker rm --force $container >/dev/null 2>&1 || true
    sleep 1
  done
  exit $status
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Fetching TeX Live's source"
mkdir "$work/sources" "$work/texlive" "$work/out"
if [ "${TEXLIVE_SOURCE:-}" ]; then
  cp "$TEXLIVE_SOURCE" "$work/sources/$texlive"
else
  curl -fsSL --retry 3 -o "$work/sources/$texlive" "$texlive_url"
fi
echo "$texlive_sha512  $work/sources/$texlive" | sha512sum --check --quiet
tar -xJf "$work/sources/$texlive" -C "$work/texlive" --strip-components=1 --no-same-owner
patch --silent --strip=1 --directory="$work/texlive" <"$recipe/luatex.patch"
cp "$recipe/record.h" "$work/texlive/texk/web2c/luatexdir/tex/"

within sh /recipe/engine.sh
# The reader of our TeX Live files, which format.mjs needs, for the source archive.
mkdir "$work/texlive-tools"
cp "$recipe/../texlive/lookup.mjs" "$work/texlive-tools/"
within sh /recipe/pack.sh
within node /recipe/test/run.mjs /work/out
within node /recipe/test/lists.mjs /work/out
within node /recipe/test/drawings.mjs /work/out
within node /recipe/test/saved.mjs /work/out
within node /recipe/test/smoke.mjs /work/out
within node /recipe/test/bindings.mjs /work/out
within node /recipe/test/lua.mjs /work/out
if [ "${TEXLIVE_BUNDLE:-}" ]; then
  node "$recipe/format.mjs" "$work/out" "$TEXLIVE_BUNDLE"
  (cd "$work/out" && sha256sum --check "$recipe/format-checksum.txt")
  node "$recipe/test/article.mjs" "$work/out" "$TEXLIVE_BUNDLE"
fi

echo "Comparing with checksums.txt"
cd "$work/out"
sha256sum --check "$recipe/checksums.txt" || {
  echo "This is another engine. Its checksums:" >&2
  sha256sum luatex.wasm luatex.mjs "tex-engine-$version.tgz"
  exit 1
}
