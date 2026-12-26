cd ~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch
bash ../build-tests.sh; nice node h3/all.mjs wasm-final.json 4; nice cargo test --manifest-path ../rtex-core/Cargo.toml -p rtex-core --no-fail-fast -- --test-threads 3 > ../native-final.log 2>&1
