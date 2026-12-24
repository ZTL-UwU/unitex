# S2 prototype: Texyon as the live LaTeX preview

Throwaway code for spike S2. Never merge this branch. The findings are in `docs/spikes/S2-texyon.md` on `main`.

Needs Node 26, TeX Live 2026 with `latexmk` and `xelatex`, `pdfinfo` and `pdftoppm`, and Chromium (and Firefox) from Playwright's cache. Linux only, because memory is read from `/proc`.

    npm ci
    sh fetch.sh            # test documents at fixed commits, about 2.5 minutes
    sh fetch.sh bibtex     # optional: BibTeX as WASM, needs rustup and wasm32-wasip1

`fetch.sh` writes to `.work/`, which Git ignores, like the parts of Texyon's bundle that the test server saves there. Neither the documents nor Texyon's files are in this repository.

| Command | Measures |
|---|---|
| `node test/first.mjs --doc=fpga2 --mode=raster` | Start and first build |
| `node test/edits.mjs --doc=fpga2 --mode=raster --tailDelay=1500 --run=1` | 555 edits. Also `--mode=svg`, `--svgAs=img`, `--throttle=4`, `--browser=firefox`, `--dpr=2`, `--live`, `--warm`, `--stations=1` |
| `node test/preamble.mjs` | Where a change makes the engine start again |
| `node test/refs.mjs` | References without export, BibTeX in the loop |
| `node test/interface.mjs` | Changed pages, versions, commands, search, whole text against `LiveText`, export |
| `node test/errors.mjs` | Broken input, `cancel()`, endless documents, crashes |
| `node test/fonts.mjs`, `node test/cjk.mjs` | Fonts that the live pages can and cannot draw |
| `node test/files.mjs` | Files deleted while the engine is open |
| `node test/bundle.mjs` | Package server that is ours, slow, down or wrong |
| `node test/samples.mjs`, `node test/native-samples.mjs <empty folder>` | The samples in `samples/`, in Texyon and in XeLaTeX |
| `node test/visual.mjs --doc=hott --native=<pdf>` | Pictures of live pages next to XeLaTeX's |
| `python3 -I test/compare.py ours.pdf native.pdf` | Two PDFs, pixel by pixel |

`run.sh <seconds> <command>` waits for a quiet machine and takes the lock that agents on this machine share. `queue1.sh` to `queue5.sh` are the runs in the report. `slow.sh` limits the CPU. `runs/` has the output, and `runs/summary.txt` the pooled numbers from `test/summary.mjs`. Times in it are in milliseconds and come with the load average.

`harness/` is the page: `harness.js` is the viewer and the scheduler, `bench.js` types the edits, `nested.js` runs Texyon inside a worker of our own.

Licences: `bibtex/texyon.patch` changes MIT-licensed crates of Texyon 0.4.0. `@texyon/wasm` itself has an AGPL engine and comes from npm.
