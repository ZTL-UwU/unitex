# bash webkit.sh <doc> [stations]: WebKit needs libraries of Ubuntu, so it runs in Playwright's container, without network
cd ~/.cache/unitex-scratch/rtex-wasm; B=$HOME/.cache/ms-playwright
flock ~/.cache/unitex-heavy.lock docker run --rm --network none --init --ipc=host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/w:ro" -v "$PWD/runs3:/w/runs3" -v "$PWD/pw:/pw:ro" -e PW=/pw -v "$B:/b/ms-playwright:ro" -e PLAYWRIGHT_BROWSERS_PATH=/b/ms-playwright mcr.microsoft.com/playwright:v1.66.0-noble timeout 2400 node /w/h3/browser.mjs webkit $1 ${2:-3} > runs3/webkit-$1.txt 2>&1; echo "webkit $1 $?"
