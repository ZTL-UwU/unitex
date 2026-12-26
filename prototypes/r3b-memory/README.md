# R3b prototype: less memory, and full runs from snapshots

Throwaway code for trial R3b. Never merge this branch. The findings are in `docs/spikes/R3b-memory.md` on `main`. It builds on `../r3-core`.

| File | Does |
|---|---|
| `memory.patch` | The changes to realtime-tex, after `no-threads.patch` of R3 (MIT, like the project) |
| `build-lib.sh`, `relink.sh`, `tests4.sh` | Build the core and the engine, and run the core's tests |
| `harness/store.js`, `scratch.js`, `storefs.js` | Files that stay outside of memory until someone reads them |
| `harness/blocks.js`, `hash.c`, `book.js` | Snapshots of full runs, and which one a run can go on from |
| `harness/worker.js`, `host.js`, `wasi.js` | The two workers |
| `harness/late.mjs` | One edit per file, and with `CHECK=1` whether a continued run gives the same as a whole one |
| `harness/browser.mjs`, `page.js`, `browsers.sh`, `webkit.sh` | The 555 edits of S2 in browsers, with the memory of the tab |
| `harness/t-store.mjs`, `blocks-test.mjs`, `hash-test.mjs` | Random tests of the files and snapshots |
| `harness/prof.mjs` | What the worker for full runs allocates |
| `runs/` | Output. `late-*` are with earlier versions of the code, `last-*` with the final one |

`hash.wasm` is built with `clang --target=wasm32 -O3 -msimd128 -nostdlib -Wl,--no-entry,--import-memory`. It must not write into the memory that it imports, which is the engine's: check that it has no `store` instruction.
