cd ~/.cache/unitex-scratch/rtex-wasm
for d in ${@:-fpga hott howell}; do flock ~/.cache/unitex-heavy-2.lock timeout 1700 node h3/bench.mjs $d 3 --record > runs3/node-$d.txt 2>&1; echo "$d $? $(cut -d' ' -f1-3 /proc/loadavg)"; done
