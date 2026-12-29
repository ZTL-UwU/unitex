#!/bin/sh
# Makes the linked engine mark each block of memory that it writes to: marks.py in
# the module, mark-glue.mjs in its script. Runs in the container. See engine.sh.
set -eu
cd /work
mv out/luatex.wasm plain.wasm
wasm-dis --all-features plain.wasm -o plain.wat
node /recipe/mark-glue.mjs out/luatex.mjs
python3 /recipe/marks.py
wasm-opt --enable-bulk-memory --enable-exception-handling --enable-simd \
    --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    --enable-multivalue --enable-reference-types --always-inline-max-function-size=60 \
    --inlining-optimizing marked.wat -o out/luatex.wasm
