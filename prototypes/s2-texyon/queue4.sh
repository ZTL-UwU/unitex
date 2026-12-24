# About 4 times slower, and one more hott run for its memory.
for i in 1 2 3; do ./run.sh 590 ./slow.sh node test/edits.mjs --tailDelay=1500 --doc=fpga2 --mode=raster --run=$i --tag=slow --stations=1 2>&1; done
./run.sh 420 node test/edits.mjs --tailDelay=1500 --doc=hott --mode=raster --run=3 2>&1
