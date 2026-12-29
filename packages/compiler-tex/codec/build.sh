#!/bin/sh
# Run from packages/compiler-tex with clang 23 and wasm-ld.
set -eu
out=$(mktemp)
trap 'rm -f "$out"' EXIT
clang --target=wasm32 -O3 -msimd128 -nostdlib \
  -Wl,--no-entry,--strip-all,--export=encode,--export=decode,--export=init,--export=input,--export=output,-z,stack-size=1024 \
  codec/zeros.c -o "$out"
node --input-type=module - "$out" <<'JS'
import {readFileSync,writeFileSync} from "node:fs"
const data=readFileSync(process.argv[2]).toString("base64")
writeFileSync("src/zeros-wasm.ts",`// Generated from codec/zeros.c by sh codec/build.sh.
export const binary = "${data}"
`)
JS
bun fmt src/zeros-wasm.ts
