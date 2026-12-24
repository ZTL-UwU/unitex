e() { ./run.sh 420 node test/edits.mjs "$@" 2>&1; }
e --doc=fpga2 --mode=raster --run=1 --tailDelay=1500
e --doc=fpga2 --mode=svg --run=1 --tailDelay=1500
e --doc=howell --mode=raster --run=1 --tailDelay=1500
e --doc=hott --mode=raster --run=1 --tailDelay=1500
e --doc=fpga2 --mode=raster --run=2 --tailDelay=1500
e --doc=fpga2 --mode=raster --run=3 --tailDelay=1500
