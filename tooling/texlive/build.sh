#!/usr/bin/env bash
# Usage: bash tooling/texlive/build.sh ENGINE_FOLDER NEW_OUTPUT_FOLDER
set -euo pipefail
here=$(dirname "$(realpath "$0")")
engine=$(realpath "${1:?missing engine directory}")
output=$(realpath -m "${2:?missing output directory}")
[[ -f $engine/host.wasm && -f $engine/host.mjs && ! -e $output ]]
export TZ=UTC LC_ALL=C
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
bash "$here/source.sh"
xz -dc texlive-20260301-texmf.tar.xz | python3 "$here/select.py"
node "$here/generate.mjs" "$engine"
node "$here/pack.mjs" "$output"
