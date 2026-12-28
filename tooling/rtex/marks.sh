#!/bin/sh
set -eu
cd /work
if [ "$#" = 0 ]; then
  mv out/live.wasm plain.wasm
  wasm-dis --all-features plain.wasm -o plain.wat
  node /recipe/mark-glue.mjs out/live.mjs
  set -- live
fi
for variant do
  python3 /recipe/marks.py "$variant"
  wasm-opt --enable-bulk-memory --enable-exception-handling --enable-simd \
    --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    --enable-multivalue --enable-reference-types --enable-multimemory --always-inline-max-function-size=60 \
    --inlining-optimizing marked.wat -o "out/$variant.wasm"
done
