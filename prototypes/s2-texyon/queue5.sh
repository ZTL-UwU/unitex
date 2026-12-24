# More runs of the thesis at other places, and the warm-up in the HoTT book.
for i in 2 3; do
  ./run.sh 400 node test/edits.mjs --tailDelay=1500 --doc=howell --mode=raster --run=$i --stations=1 2>&1
  ./run.sh 400 node test/edits.mjs --tailDelay=1500 --doc=howell --mode=raster --run=$i --stations=1 --warm --tag=warm 2>&1
done
./run.sh 420 node test/edits.mjs --tailDelay=1500 --doc=hott --mode=raster --run=1 --warm --tag=warm 2>&1
