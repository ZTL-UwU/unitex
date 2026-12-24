# warm-up, first builds, exports and pictures.
r() { limit=$1; shift; ./run.sh "$limit" node "$@" 2>&1; }
for i in 1 2 3; do r 60 test/first.mjs --doc=fpga2 --mode=raster; r 60 test/first.mjs --doc=hott --mode=raster; r 90 test/first.mjs --doc=howell --mode=raster; done
r 60 test/first.mjs --doc=fpga2 --mode=svg
r 60 test/first.mjs --doc=hott --mode=svg
r 200 test/visual.mjs --doc=fpga2 --mode=raster --pages=1,25,63,120,200 --native=.work/ref/fpga2/main.pdf
r 200 test/visual.mjs --doc=hott --mode=raster --pages=20,60,150,300,420 --native=.work/ref/hott/hott-online.pdf --export
r 400 test/visual.mjs --doc=howell --mode=raster --pages=5,40,90,140 --native=.work/ref/howell/main.pdf --export
r 590 test/edits.mjs --tailDelay=1500 --doc=howell --mode=raster --run=1 --warm --tag=warm
for i in 1 2 3; do r 420 test/edits.mjs --tailDelay=1500 --doc=fpga2 --mode=raster --run=$i --warm --tag=warm; done
