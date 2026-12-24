#!/bin/sh
# Every remote edit case in every combination, five browsers at a time. One summary line each; details go to runs/.
cd "$(dirname "$0")/.." && mkdir -p runs
for where in "chromium editcontext" "chromium textarea" "firefox textarea"; do
  for how in "immediate task" "immediate-raw task" "hold task" "hold sync" "hold-line task"; do echo "$where $how"; done
done | xargs -P 5 -L 1 sh -c 'f="runs/$0-$1-$2-$3.txt"; timeout 90 node test/run-matrix.ts "$0" "$1" "$2" "$3" > "$f" 2>&1; tail -2 "$f"'
