#!/bin/sh
# Runs a command and its browser on 40% of one core, which makes the first build
# about 4 times slower. Chromium's own CPU
# slowdown only reaches the page, not the worker that Texyon runs in. Without
# a session bus, Chromium cannot move itself out of the limited scope.
exec systemd-run --user --scope -q -p CPUQuota=40% -p CPUQuotaPeriodSec=10ms env DBUS_SESSION_BUS_ADDRESS=disabled: "$@"
