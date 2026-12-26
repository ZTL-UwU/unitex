cd ~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch
bash webkit.sh fpga 3
for d in hott howell; do
  while [ $d = howell ] && ! grep -q "^why not live" runs3/node-howell.txt; do sleep 5; done; sleep 4
  timeout 400 node h3/bench.mjs $d 0 --record > runs3/record-$d.txt 2>&1; node h3/pack3.mjs $d; bash browsers.sh $d chromium
done
