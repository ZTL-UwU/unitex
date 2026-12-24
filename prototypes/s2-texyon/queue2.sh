# The rest of the edit runs, one after the other. Each takes the lock for itself.
e() { limit=$1; shift; ./run.sh "$limit" node test/edits.mjs --tailDelay=1500 "$@" 2>&1; }
e 590 --doc=howell --mode=raster --run=1
e 420 --doc=fpga2 --mode=svg --run=2
e 420 --doc=fpga2 --mode=svg --run=3
e 420 --doc=fpga2 --mode=svg --run=1 --svgAs=img --tag=img --stations=1
for i in 1 2 3; do e 500 --doc=fpga2 --mode=raster --run=$i --throttle=4 --tag=x4 --stations=1; done
for i in 1 2 3; do e 420 --doc=fpga2 --mode=raster --run=$i --browser=firefox --stations=1; done
e 420 --doc=fpga2 --mode=raster --run=1 --dpr=2 --tag=dpr2 --stations=1
e 420 --doc=fpga2 --mode=raster --run=1 --live --tag=live --stations=1
e 420 --doc=hott --mode=raster --run=2
e 420 --doc=howell --mode=svg --run=1 --stations=1
e 300 --doc=fpga --mode=raster --run=1 --stations=1 --plan='{"type":1,"line":1}'
