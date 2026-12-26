set -e; cd ~/.cache/unitex-scratch/rtex-core; W=~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch
CARGO_TARGET_DIR=$PWD/target-lib cargo build -p rtex-core --lib --release --target wasm32-wasip1 2>&1 | tail -1
cp target-lib/wasm32-wasip1/release/rtex_core.wasm $W/web/core.full.wasm; llvm-strip $W/web/core.full.wasm -o $W/web/core.wasm
$W/emsdk/upstream/bin/wasm-opt -O3 --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals --enable-reference-types --enable-multivalue $W/web/core.wasm -o $W/web/core.o3.wasm; ls -l $W/web/core.o3.wasm
