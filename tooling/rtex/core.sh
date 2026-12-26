#!/bin/sh
# Builds core.wasm, realtime-tex with rtex.patch, and lists its crates.
# Runs in the container with Rust. See build.sh.
set -eu
export LC_ALL=C TZ=UTC CARGO_HOME=/work/cargo CARGO_TARGET_DIR=/work/target
export PATH="/usr/local/cargo/bin:$PATH"
cd /work/rtex
rustup target add wasm32-wasip1

# No names of folders in the messages of panics.
export RUSTFLAGS="--remap-path-prefix=/work/cargo=/cargo --remap-path-prefix=/work/rtex=/rtex -C strip=symbols"
cargo build --release --locked --package rtex-core --lib --target wasm32-wasip1
cp /work/target/wasm32-wasip1/release/rtex_core.wasm /work/core.wasm

cargo tree --locked --package rtex-core --target wasm32-wasip1 --edges normal \
  --prefix none --format '{p}|{l}' | sed 's/ (.*)|/|/; s/ (\*)$//' | sort -u |
  grep -v '^rtex-core ' >/work/crates.txt
cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" /work/rust-library.html
