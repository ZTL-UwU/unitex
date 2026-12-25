# R1 prototype: LuaHBTeX as WebAssembly

Throwaway code for trial R1. Never merge this branch. The findings are in `docs/spikes/R1-luatex-wasm.md` on `main`.

| File | Does |
|---|---|
| `build.sh`, `link.sh`, `env.sh` | Fetch, check and build TeX Live's LuaHBTeX 1.24.0, natively and with Emscripten 7.0.5 |
| `ref.sh`, `nenv.sh` | Native reference runs of the documents of S2 with LuaLaTeX, and the settings our own native build needs |
| `trace.c` | Lists the files that a native run opens |
| `harness/pack.mjs`, `dir2pack.mjs` | Put those files into one |
| `harness/engine.js`, `run.mjs` | One run in a fresh engine, in Node |
| `harness/worker.js`, `browser.mjs`, `browsers.sh` | The same in Chromium, Firefox and WebKit, with the memory of the largest process |
| `harness/pdfdiff.py` | Compares two PDFs object by object |
| `runs/` | Output of the runs in the report |

The documents are those of `prototypes/s2-texyon/fetch.sh` on the branch `s2-prototype`. The FPGA and HoTT books got one line more at the top, for pdfTeX's old commands:

    \RequirePackage{luatex85}\RequirePackage{pdftexcmds}\makeatletter\let\pdfstrcmp\pdf@strcmp\let\pdffilemoddate\pdf@filemoddate\makeatother

The engine built here is GPL 2 or later. Neither it nor the documents are in this repository.
