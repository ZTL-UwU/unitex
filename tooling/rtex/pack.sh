#!/bin/sh
# Packs what engine.sh and core.sh made into two archives: the engine as a
# package, and the whole source it was built from. Runs in the container with
# Emscripten. See build.sh.
set -eu
export LC_ALL=C TZ=UTC
export PATH="$EMSDK/upstream/bin:$PATH"

wasm-opt -O3 --enable-bulk-memory --enable-sign-ext \
  --enable-nontrapping-float-to-int --enable-mutable-globals \
  --enable-reference-types --enable-multivalue \
  /work/core.wasm -o /work/out/core.wasm

# The same time, owner and order for everyone.
archive() {
  tar --create --sort=name --mtime=@1772323200 --owner=0 --group=0 \
    --numeric-owner "$@"
}

rm -rf /work/package /work/source
mkdir /work/package
cd /work/package
cp /work/out/host.mjs /work/out/host.wasm /work/out/core.wasm /work/out/hash.wasm .
mkdir tex
cp -R /work/rtex/tex/*.lua /work/rtex/tex/latex tex/
cp /recipe/luatex.patch /recipe/live.patch /recipe/record.inc /recipe/bridge.c .
cp /work/out/live.mjs /work/out/live.wasm /recipe/protocol.mjs /recipe/sources.mjs .
cp /recipe/pages.lua tex/
sed "s/VERSION/$VERSION/g; s/RTEX_COMMIT/$RTEX_COMMIT/; s/TEXLIVE/$TEXLIVE/" /recipe/package.md >README.md
node /recipe/notices.mjs
cat >package.json <<JSON
{
  "name": "@unitex/rtex-engine",
  "version": "$VERSION",
  "description": "LuaHBTeX and the core of realtime-tex as WebAssembly, for unitex",
  "license": "GPL-3.0-or-later AND MIT AND BSD-2-Clause AND BSD-3-Clause",
  "type": "module",
  "exports": { "./*": "./*" }
}
JSON
# Nothing in them is a program, whatever the files were before.
archive --mode=a-x,u=rwX,go=rX -C /work package >/work/package.tar
gzip -n -9 </work/package.tar >"/work/out/rtex-engine-$VERSION.tgz"

mkdir /work/source
cp "/work/sources/$TEXLIVE" /work/sources/realtime-tex.tar /work/source/
cp -R /recipe /work/source/recipe
cp -R /work/texlive-tools /work/source/texlive
archive --mode=a-x,u=rwX,go=rX -C /work --transform="s,^source,rtex-engine-$VERSION-source," source \
  >"/work/out/rtex-engine-$VERSION-source.tar"
