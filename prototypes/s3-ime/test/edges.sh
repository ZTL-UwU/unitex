#!/bin/sh
# Edge cases of holding, for both release times, four browsers at a time.
cd "$(dirname "$0")/.." && mkdir -p runs
for where in "chromium editcontext" "chromium textarea" "firefox textarea"; do
  for when in task sync; do echo "$where $when"; done
done | xargs -P 4 -L 1 sh -c 'timeout 60 node test/edges.ts "$0" "$1" "$2" > "runs/edges-$0-$1-$2.txt" 2>&1'
cat runs/edges-*.txt
