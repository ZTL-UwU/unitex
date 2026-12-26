# bash browsers.sh <doc> <browser>...: the 555 edits, one browser after the other
cd ~/.cache/unitex-scratch/rtex-wasm; export TMPDIR=~/.cache/unitex-scratch PLAYWRIGHT_SKIP_BROWSER_GC=1 PW=$HOME/.t3/projects/unitex; d=$1; shift
for b in "$@"; do flock ~/.cache/unitex-heavy.lock timeout 2400 node h3/browser.mjs $b $d 3 > runs3/$b-$d.txt 2>&1; echo "$b $d $?"; done
