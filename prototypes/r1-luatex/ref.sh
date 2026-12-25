cd $HOME/.cache/unitex-scratch/rtex-wasm/docs/$1
export SOURCE_DATE_EPOCH=1700000000 FORCE_SOURCE_DATE=1
r(){ timeout 280 nice lualatex --no-shell-escape --interaction=nonstopmode --file-line-error $2 > /dev/null 2>&1; }
r $1 $2; bibtex $2 >/dev/null 2>&1; [ -f $2.idx ] && makeindex $2 >/dev/null 2>&1; r $1 $2; r $1 $2
echo "$1 $(pdfinfo $2.pdf | grep Pages) errors: $(grep -cE '^(!|[^ ]*:[0-9]+: )' $2.log)"; grep -E '^(!|[^ ]*:[0-9]+: )' $2.log | sort | uniq -c | sort -rn | head -5
