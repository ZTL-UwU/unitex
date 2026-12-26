# one.sh <test program> <filter> : runs it with everything it says
D=$HOME/.cache/unitex-scratch/rtex-core/target/wasm32-wasip1/release/deps; F=$(ls -t $D/$1-*.wasm | head -1); shift
exec timeout ${T:-100} node $(dirname $0)/test.mjs $F --test-threads=1 --nocapture "$@"
