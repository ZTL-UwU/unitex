cd ~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch
bash ../build-tests.sh; nice node h4/all.mjs wasm-r3b.json 4 > ../wasm-r3b.log 2>&1 & 
nice cargo test --manifest-path ../rtex-core/Cargo.toml -p rtex-core --no-fail-fast -- --test-threads 3 > ../native-r3b.log 2>&1; wait; cat ../wasm-r3b.log
grep -E "^test result|^test .*FAILED|panicked" ../native-r3b.log | sort | uniq -c
