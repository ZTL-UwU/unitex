cd ~/.cache/unitex-scratch/rtex-wasm; export PW=$PWD/pw
quiet(){ for i in $(seq 60); do l=$(cut -d. -f1 /proc/loadavg); [ $l -lt 3 ] && return; sleep 5; done; echo "never quiet"; }
nat(){ (. ./nenv.sh; cd n/$1; s=$(date +%s%N); ../../native/texk/web2c/luahbtex --no-shell-escape --interaction=batchmode -progname=lualatex -fmt=$HOME/.cache/unitex-scratch/rtex-wasm/nfmt/lualatex $2 </dev/null >/dev/null 2>&1; echo "native $1 $(( ($(date +%s%N)-s)/1000000 )) ms, load $(cut -d' ' -f1 /proc/loadavg)"); }
for i in 1 2; do for x in "fpga main" "hott hott-online" "howell main"; do quiet
 [ $i = 9 ] && nat ${=x}; for b in chromium firefox; do timeout 150 node h/browser.mjs $b ${=x} 2>&1 | grep "^$b" | cut -c1-400; done
 docker image inspect mcr.microsoft.com/playwright:v1.66.0-noble >/dev/null 2>&1 && docker run --rm --network none --init --ipc=host -u $(id -u):$(id -g) -e HOME=/tmp -e TZ=America/Vancouver -e PW=/pw -e PLAYWRIGHT_BROWSERS_PATH=/b -v $PWD:/w:ro -v $PW:$PW:ro -e PW=$PW -v $HOME/.cache/ms-playwright:$HOME/.cache/ms-playwright:ro -e PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright mcr.microsoft.com/playwright:v1.66.0-noble timeout 150 node /w/h/browser.mjs webkit ${=x} 2>&1 | cut -c1-400 | tail -n 4
done; done; echo finished
