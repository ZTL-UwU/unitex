cd $HOME/.cache/unitex-scratch/rtex-wasm; . ./env.sh; . emsdk/emsdk_env.sh 2>/dev/null; cd wasm/texk/web2c
F="-O3 -std=gnu17 -DZ_HAVE_UNISTD_H -D_GNU_SOURCE -D_LARGEFILE64_SOURCE -DSOCKET_SELECT -sSUPPORT_LONGJMP=wasm -fwasm-exceptions -Wno-implicit-function-declaration -Wno-int-conversion -Wno-incompatible-function-pointer-types"
nice timeout 100 make -j4 luahbtex CFLAGS="$F" CXXFLAGS="$(echo $F | sed s/-std=gnu17//)" > ../../make4.log 2>&1; grep -E "error:|\*\*\*" ../../make4.log | head
cd $W; OUT=snap FNS=_main,_host_go_on,_host_sync_files,_host_waits,_sbrk RT=,stackSave,stackRestore,wasmMemory bash link.sh 2>&1 | tail -n 5
