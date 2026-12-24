#!/bin/sh
# Waits for a quiet machine, then takes the shared lock. run.sh <seconds> <command...>
limit=$1; shift
i=0
while [ "$(cut -d. -f1 /proc/loadavg)" -ge 6 ] && [ $i -lt 48 ]; do sleep 5; i=$((i+1)); done
exec flock -w 540 "$HOME/.cache/unitex-heavy.lock" timeout "$limit" "$@"
