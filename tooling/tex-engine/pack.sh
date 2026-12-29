#!/bin/sh
# Packs what engine.sh made into two archives: the engine as a package, and the
# whole source it was built from. Runs in the container with Emscripten. See
# build.sh.
set -eu
export LC_ALL=C TZ=UTC

# The same time, owner and order for everyone.
archive() {
  tar --create --sort=name --mtime=@1772323200 --owner=0 --group=0 \
    --numeric-owner "$@"
}

mkdir /work/package
cd /work/package
cp /work/out/luatex.mjs /work/out/luatex.wasm .
cp /recipe/protocol.mjs /recipe/sources.mjs .
cp -R /recipe/tex .
cp /recipe/luatex.patch /recipe/record.h /recipe/bridge.c /recipe/tick.c .
sed "s/VERSION/$VERSION/g; s/TEXLIVE/$TEXLIVE/" /recipe/package.md >README.md
node /recipe/notices.mjs
cat >package.json <<JSON
{
  "name": "@unitex/tex-engine",
  "version": "$VERSION",
  "description": "LuaHBTeX with checkpoints as WebAssembly, for unitex",
  "license": "GPL-3.0-or-later AND MIT",
  "type": "module",
  "exports": { "./*": "./*" }
}
JSON
# Nothing in them is a program, whatever the files were before.
archive --mode=a-x,u=rwX,go=rX -C /work package >/work/package.tar
gzip -n -9 </work/package.tar >"/work/out/tex-engine-$VERSION.tgz"

mkdir /work/source
cp "/work/sources/$TEXLIVE" /work/source/
cp -R /recipe /work/source/recipe
cp -R /work/texlive-tools /work/source/texlive
archive --mode=a-x,u=rwX,go=rX -C /work --transform="s,^source,tex-engine-$VERSION-source," source \
  >"/work/out/tex-engine-$VERSION-source.tar"
