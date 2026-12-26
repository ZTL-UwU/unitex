# bash browsers.sh <lock> <stations> <doc> <browser>...: the edits, one browser after the other
cd ~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch PROFILES=$HOME/.cache/unitex-scratch/profiles PLAYWRIGHT_SKIP_BROWSER_GC=1 PW=$HOME/.t3/projects/unitex; l=$1; n=$2; d=$3; shift 3
for b in "$@"; do flock ~/.cache/unitex-$l.lock nice -n 19 timeout 2400 node h4/browser.mjs $b $d $n > runs3b/$b-$d-$n.txt 2>&1; echo "$b $d $?"; done
