#!/bin/sh
# Builds core.wasm, realtime-tex with rtex.patch, and lists its crates.
# Runs in the container with Rust: `core.sh fetch` downloads the crates, whose
# checksums are in Cargo.lock, and `core.sh build` needs no network. See build.sh.
set -eu
export LC_ALL=C TZ=UTC CARGO_HOME=/work/cargo CARGO_TARGET_DIR=/work/target
export PATH="/usr/local/cargo/bin:$PATH"
target=wasm32-wasip1
cd /work/rtex
if [ "$1" = fetch ]; then
  cargo fetch --quiet --locked
  exit
fi
rust=$(rustc --print sysroot)
cp -R "/work/rust-std/lib/rustlib/$target" "$rust/lib/rustlib/"

# No names of folders in the messages of panics.
export RUSTFLAGS="--remap-path-prefix=/work/cargo=/cargo --remap-path-prefix=/work/rtex=/rtex -C strip=symbols"
cargo build --release --frozen --package rtex-core --lib --target $target
cp /work/target/$target/release/rtex_core.wasm /work/core.wasm

cargo tree --frozen --package rtex-core --target $target --edges normal \
  --prefix none --format '{p}|{l}' >/work/crates.raw
sed 's/ (.*)|/|/; s/ (\*)$//; /^rtex-core /d' /work/crates.raw >/work/crates.all
sort -u /work/crates.all >/work/crates.txt
cp "$rust/share/doc/rust/COPYRIGHT-library.html" /work/rust-library.html
