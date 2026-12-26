# R3 prototype: rtex's core without threads, in WebAssembly

Throwaway code for trial R3. Never merge this branch. The findings are in `docs/spikes/R3-core-without-threads.md` on `main`. It uses the build, the files and the documents of `../r1-luatex` and `../r2-snapshots`.

| File | Does |
|---|---|
| `no-threads.patch` | The changes to realtime-tex at commit `5837ebc` (MIT, like the project) |
| `engine.patch`, `harness/tick.c` | The changes to LuaHBTeX of TeX Live 2026, with those of R2 (GPL 2 or later) |
| `build-tests.sh`, `build-lib.sh`, `relink.sh` | Build the core's tests, the core and the engine |
| `harness/store.js`, `storefs.js`, `wasi.js`, `host.js` | Files in memory that the core and the engines share, and the functions that the core calls |
| `harness/test.mjs`, `one.sh`, `all.mjs`, `fails.mjs` | Run the core's own tests as WebAssembly |
| `harness/worker.js` | The core with the live engine in one worker, and full runs in another |
| `harness/bench.js`, `bench.mjs`, `browser.mjs` | The 555 edits of S2, in Node and in browsers |
| `node3.sh`, `browsers.sh`, `webkit.sh`, `queue.sh`, `pack3.mjs` | All runs, and the files that a browser needs |
| `runs/` | Output |

The scripts expect the folder of the trial: `h3/` for the harness, `web/` for the engine and the core, `packs/` for the files, `rtex-core/` beside it for the changed realtime-tex.
