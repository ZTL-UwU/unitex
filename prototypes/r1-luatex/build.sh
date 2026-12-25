#!/bin/sh
# LuaHBTeX as WebAssembly, and natively from the same sources. These are the steps
# that worked, put together afterwards. Not run again from an empty folder: that is R4.
#   sh build.sh fetch | native | wasm
# Needs $W (default ~/.cache/unitex-scratch/rtex-wasm), about 4 GB, and gcc, make, xz, gpg.
set -eu
W=${W:-$HOME/.cache/unitex-scratch/rtex-wasm}; here=$(cd "$(dirname "$0")" && pwd); . "$here/env.sh"
U=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/texlive-20260301-source.tar.xz
case $1 in
fetch)
  # CTAN's mirrors carry another packing of it, which does not match the checksum. It differs only in Asymptote.
  mkdir -p "$W/dl" "$W/src"; cd "$W/dl"; for f in "" .sha512 .sha512.asc; do curl -sSfLO "$U$f"; done
  curl -sSfL https://www.tug.org/texlive/files/texlive.asc | gpg --import
  gpg --verify texlive-20260301-source.tar.xz.sha512.asc; sha512sum -c texlive-20260301-source.tar.xz.sha512
  tar xJf texlive-20260301-source.tar.xz -C "$W/src" --strip-components=1
  git clone --depth 1 https://github.com/emscripten-core/emsdk.git "$W/emsdk"; cd "$W/emsdk"; ./emsdk install 7.0.5; ./emsdk activate 7.0.5 ;;
native|wasm)
  F="-std=gnu17 -DZ_HAVE_UNISTD_H -D_GNU_SOURCE -D_LARGEFILE64_SOURCE"; run= host=
  if [ "$1" = wasm ]; then
    . "$W/emsdk/emsdk_env.sh"; run=emmake; host="--host=wasm32-unknown-emscripten --build=x86_64-pc-linux-gnu"
    F="-O3 $F -DSOCKET_SELECT -sSUPPORT_LONGJMP=wasm -fwasm-exceptions -Wno-implicit-function-declaration -Wno-int-conversion -Wno-incompatible-function-pointer-types"
  else F="-O2 $F"; fi
  X=$(echo "$F" | sed 's/-std=gnu17//'); mkdir -p "$W/$1"; cd "$W/$1"
  # shellcheck disable=SC2086
  CFLAGS=$F CXXFLAGS=$X ${run:+emconfigure} bash "$W/src/configure" $OPTS $host
  $run make -k -j8 || true                                   # configures libs and texk
  sed -i '/^MAKE_SUBDIRS/s/ icu / /; /^CONF_SUBDIRS/s/ icu / /' libs/Makefile   # large, and not linked
  $run make -k -j8 || true
  $run make -C texk/web2c -j8 luahbtex CFLAGS="$F" CXXFLAGS="$X" > make3.log
  # `link.sh` links again as a module, with the last line of that log.
  [ "$1" = native ] || sh "$here/link.sh" ;;
esac
