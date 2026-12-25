cd $HOME/.cache/unitex-scratch/rtex-wasm; . ./env.sh; . emsdk/emsdk_env.sh 2>/dev/null; cd wasm/texk/web2c
L=$(tail -n 1 ${LOG:-../../make3.log} | sed "s/^libtool: link: //; s/ -o luahbtex / /; s/-Wl,--export-dynamic//")
eval $L -o $W/web/${OUT:-lua}.mjs $1 -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node -sFORCE_FILESYSTEM -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=128MB -sMAXIMUM_MEMORY=4GB -sMEMORY_GROWTH_GEOMETRIC_STEP=0.2 -sSTACK_SIZE=8MB -sEXPORTED_FUNCTIONS=${FNS:-_main} -sEXPORTED_RUNTIME_METHODS=FS,callMain,HEAPU8,ENV${RT:-}
ls -l $W/web; 
