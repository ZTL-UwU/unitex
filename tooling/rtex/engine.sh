#!/bin/sh
# Builds host.wasm and host.mjs: LuaHBTeX with luatex.patch, for a worker or Node.
# Runs in the container with Emscripten, without network. See build.sh.
set -eu
export LC_ALL=C TZ=UTC EM_CACHE=/work/emscripten-cache
export PATH="$EMSDK/upstream/bin:$PATH"
jobs=$(nproc)

options="--disable-all-pkgs --enable-web2c --disable-synctex --disable-web-progs
  --disable-ipc --disable-shared --disable-largefile --disable-hitex --without-x
  --disable-native-texlive-build --disable-dependency-tracking
  --without-system-harfbuzz --without-system-zlib --without-system-libpng
  --without-system-pplib --without-system-zziplib --without-system-kpathsea"
for engine in tex etex ptex eptex uptex euptex aleph pdftex xetex luatex \
  luajittex luajithbtex mf mflua mfluajit mp pmp upmp; do
  options="$options --disable-$engine"
done

# Configures and makes one folder of TeX Live, as its own makefiles do for each.
# TeX Live's `make` stops at ICU, which LuaHBTeX does not use.
part() {
  folder=$1
  shift
  command=$(sed "s,auxdir/auxsub,$folder,g" subsubdir-conf.cmd)
  mkdir -p "$folder"
  log=$PWD/$(basename "$folder").log
  (cd "$folder" && eval "sh $command" && make -j"$jobs" "$@") >"$log" 2>&1 || {
    tail -n 60 "$log"
    echo "Building $folder failed. All of it is in $log" >&2
    return 1
  }
}
# The same for folders that do not need each other.
parts() {
  started=
  for each in "$@"; do
    part "$each" &
    started="$started $!"
  done
  for each in $started; do wait "$each"; done
}

mkdir /work/native /work/wasm

echo "Building ctangle, which writes a part of the engine, and what configure asks for"
cd /work/native
# shellcheck disable=SC2086
sh /work/texlive/configure $options --disable-luahbtex >build.log 2>&1
part texk/kpathsea
part texk/web2c ctangle tangle tie otangle
export PATH="$PWD/texk/web2c:$PATH"

echo "Building the engine's parts"
cd /work/wasm
flags="-O3 -DZ_HAVE_UNISTD_H -D_GNU_SOURCE -D_LARGEFILE64_SOURCE -DSOCKET_SELECT
  -sSUPPORT_LONGJMP=wasm -fwasm-exceptions
  -Wno-implicit-function-declaration -Wno-int-conversion
  -Wno-incompatible-function-pointer-types"
# On one line, which configure needs.
flags=$(printf %s "$flags" | tr -s "\n " " ")
# shellcheck disable=SC2086
CFLAGS="$flags -std=gnu17" CXXFLAGS=$flags LDFLAGS="-sSUPPORT_LONGJMP=wasm -fwasm-exceptions" \
  emconfigure sh /work/texlive/configure $options --enable-luahbtex \
  --host=wasm32-unknown-emscripten --build=x86_64-pc-linux-gnu >build.log 2>&1
parts libs/zlib libs/lua53 libs/graphite2 texk/kpathsea
parts libs/libpng libs/zziplib libs/pplib libs/harfbuzz
own="luatexdir/luahbtex-luatex.o mplibdir/luahbtex-lmplib.o
  libluahbtexspecific.a libluatex.a libff.a libluamisc.a libluasocket.a
  libluaffi.a libluaharfbuzz.a libluaharfbuzzsubset.a libmplibcore.a"
last="libmputil.a libunilib.a libmd5.a"
# shellcheck disable=SC2086
part texk/web2c $own $last lib/lib.a

echo "Linking"
cd texk/web2c
link() {
  name=$1 exports=$2
  shift 2
  libs=../../libs
  mkdir -p /work/out
  emcc -O3 -fwasm-exceptions -c /recipe/tick.c -o tick.o
  # shellcheck disable=SC2086
  em++ $flags $own tick.o "$@" \
    $libs/lua53/.libs/libtexlua53.a $libs/zziplib/libzzip.a \
    $libs/libpng/libpng.a $libs/harfbuzz/libharfbuzz.a \
    $libs/graphite2/libgraphite2.a $libs/pplib/libpplib.a $libs/zlib/libz.a \
    lib/lib.a ../kpathsea/.libs/libkpathsea.a $last \
    -o /work/out/$name.mjs -sMODULARIZE -sEXPORT_ES6 \
    -sENVIRONMENT=web,worker,node -sWASM_ASYNC_COMPILATION=0 \
    -sFORCE_FILESYSTEM -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
    -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=128MB -sMAXIMUM_MEMORY=4GB \
    -sMEMORY_GROWTH_GEOMETRIC_STEP=0.2 -sSTACK_SIZE=8MB \
    -sEXPORTED_FUNCTIONS=_main,_host_go_on,_host_sync_files,_host_waits,_sbrk$exports \
    -sEXPORTED_RUNTIME_METHODS=FS,callMain,HEAPU8,ENV,stackSave,stackRestore,wasmMemory
  node /recipe/start-again.mjs /work/out/$name.mjs
}
link host ""

# Dependency tracking is off. Recompile all LuaTeX users of equivalents.h,
# including generated sources, with the same configuration and libraries.
patch -s -d /work/texlive -p1 </recipe/live.patch
cp /recipe/record.inc /work/texlive/texk/web2c/luatexdir/tex/
find luatexdir -name '*.o' -delete
# shellcheck disable=SC2086
make -j"$jobs" $own > /work/live.log 2>&1 || { tail -60 /work/live.log; exit 1; }
emcc -O3 -fwasm-exceptions -c /recipe/bridge.c -o bridge.o
# Leave 16 MiB + padding below the data segment, one flag per 256 bytes.
link live ",_host_move,_host_insert,_host_arm,_malloc,_free" bridge.o -sGLOBAL_BASE=16781312
python3 /recipe/test/marks.py
sh /recipe/marks.sh

# A hash of the engine's memory, which it must not change.
clang --target=wasm32 -O3 -msimd128 -nostdlib -Wl,--no-entry,--import-memory \
  /recipe/hash.c -o /work/out/hash.wasm
wasm-dis --all-features /work/out/hash.wasm -o hash.wat
if grep -qE 'store|memory\.(fill|copy|init|grow|atomic)' hash.wat; then
  echo "hash.wasm writes into the engine's memory" >&2
  exit 1
fi
