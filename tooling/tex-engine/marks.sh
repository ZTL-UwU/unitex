#!/bin/sh
set -eu
cd /work
mv out/live.wasm plain.wasm
wasm-dis --all-features plain.wasm -o plain.wat
node /recipe/mark-glue.mjs out/live.mjs
python3 /recipe/marks.py
wasm-opt --enable-bulk-memory --enable-exception-handling --enable-simd \
    --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    --enable-multivalue --enable-reference-types --always-inline-max-function-size=60 \
    --inlining-optimizing marked.wat -o out/live.wasm
