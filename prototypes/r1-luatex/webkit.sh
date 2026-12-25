#!/bin/bash
# WebKit needs libraries of Ubuntu, so it runs in Playwright's container, without network.
cd ~/.cache/unitex-scratch/rtex-wasm; B=$HOME/.cache/ms-playwright; TZN=$(readlink /etc/localtime | sed 's/.*zoneinfo.//')
for i in 1 2; do for x in "fpga main" "hott hott-online" "howell main"; do
docker run --rm --network none --init --ipc=host -u "$(id -u):$(id -g)" -e HOME=/tmp -e TZ="$TZN" -v "$PWD:/w:ro" -v "$PWD/pw:/pw:ro" -e PW=/pw -v "$B:/b/ms-playwright:ro" -e PLAYWRIGHT_BROWSERS_PATH=/b/ms-playwright mcr.microsoft.com/playwright:v1.66.0-noble timeout 150 node /w/h/browser.mjs webkit $x 2>&1 | cut -c1-400 | tail -n 4
done; done
