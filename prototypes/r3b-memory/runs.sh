# The 555 edits in each browser.
cd ~/.cache/unitex-scratch/rtex-wasm
(bash h4/webkit.sh fpga 3) & (sleep 2; bash h4/browsers.sh heavy 3 howell chromium) & wait
