cd $HOME/.cache/unitex-scratch/rtex-wasm; . ./env.sh
OUT=host FNS=_main,_host_go_on,_host_sync_files,_host_waits,_sbrk RT=,stackSave,stackRestore,wasmMemory bash link.sh "../../../h/tick.o -sWASM_ASYNC_COMPILATION=0" 2>&1 | tail -n 12
# The factory is only async to import a module of Node. Without that, an engine starts at once.
sed -i 's/^async function Module(/function Module(/; s/const{createRequire}=await(import("node:module"));/const{createRequire}=process.getBuiltinModule("node:module");/' $W/web/host.mjs
grep -c "await" $W/web/host.mjs
sed -i 's/;await async function(args=programArgs)/;async function run(args=programArgs)/; s/callMain(args);postRun()}();/callMain(args);postRun()};run();/' $W/web/host.mjs
sed -i 's/if(instantiateWasm)return new Promise(resolve=>{instantiateWasm(info,(inst,mod)=>{0;resolve(receiveInstance(inst))})});/if(instantiateWasm){let made;instantiateWasm(info,(inst)=>{made=receiveInstance(inst)});return made}/' $W/web/host.mjs
grep -c "return made" $W/web/host.mjs
# Lets an engine be used again: its environment is read anew, and `beforeStart` sees its memory before the C library starts.
sed -i 's/if(!getEnvStrings.strings){/{/; s/wasmExports\["ja"\]();FS.ignorePermissions/Module["beforeStart"]?.(Module);Module["startAgain"]=wasmExports["ja"];wasmExports["ja"]();FS.ignorePermissions/' $W/web/host.mjs
grep -c 'Module\["startAgain"\]' $W/web/host.mjs
