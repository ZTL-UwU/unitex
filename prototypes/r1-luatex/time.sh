# time.sh doc main : native, then wasm in Node
cd $HOME/.cache/unitex-scratch/rtex-wasm; R=$PWD; N=$R/native/texk/web2c/luahbtex
export TEXMFCNF=/usr/share/texmf-dist/web2c SOURCE_DATE_EPOCH=1700000000 FORCE_SOURCE_DATE=1
rm -rf n/$1; cp -r docs/$1 n/$1; cd n/$1
for i in 1 2; do s=$(date +%s%N); $N --no-shell-escape --interaction=batchmode -progname=lualatex -fmt=$R/nfmt/lualatex $2 </dev/null >/dev/null 2>&1; echo "$1 native $(( ($(date +%s%N)-s)/1000000 )) ms, load $(cut -d' ' -f1 /proc/loadavg)"; done
cd $R; for i in 1 2; do rm -rf o/$1; node h/run.mjs $1,wfmt,cache o/$1 /doc/$2.pdf,/doc/$2.log --no-shell-escape --interaction=batchmode -progname=lualatex -fmt=lualatex $2; done
ls -l n/$1/$2.pdf o/$1/doc/$2.pdf | awk '{print $5,$9}'; cmp n/$1/$2.pdf o/$1/doc/$2.pdf && echo IDENTICAL
