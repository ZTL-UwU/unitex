#!/bin/sh
# Builds ../assets/bibtex.wasm from the Rust port of BibTeX in Texyon's
# repository. Needs rustup with the target wasm32-wasip1.
# This stays the source when the app no longer has Texyon: the crates below are
# MIT, unlike the engine, and nothing else has this port with these changes.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init -q "$work/texyon"
git -C "$work/texyon" fetch -q --depth 1 https://github.com/texyon-org/texyon e10c8d79b1fbe5431da90a1efe582ac4f6d7ccea
git -C "$work/texyon" checkout -q FETCH_HEAD
mkdir "$work/crates"
for crate in bridge_core engine_bibtex errors io_base status_base; do
  cp -R "$work/texyon/crates/$crate" "$work/crates/"
done
rm "$work/crates/bridge_core/build.rs"
cp "$here/main.rs" "$here/Cargo.toml" "$here/Cargo.lock" "$work/"
patch -s -d "$work" -p1 < "$here/texyon.patch"
# Without this machine's folders in the messages of panics.
export RUSTFLAGS="-C link-arg=--max-memory=134217728 --remap-path-prefix=$work=/build --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
cargo build --release --locked --target wasm32-wasip1 --manifest-path "$work/Cargo.toml"
cp "$work/target/wasm32-wasip1/release/bibtex.wasm" "$here/../assets/"
