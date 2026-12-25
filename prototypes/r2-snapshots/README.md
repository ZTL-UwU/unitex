# R2 prototype: an engine that waits, and snapshots of it

Throwaway code for trial R2. Never merge this branch. The findings are in `docs/spikes/R2-snapshots.md` on `main`. It uses the build, the files and the documents of `../r1-luatex`.

| File | Does |
|---|---|
| `host-wait.patch` | Lets LuaHBTeX return to JavaScript between two commands and go on later (GPL 2 or later, like the engine) |
| `rebuild.sh` | Compiles the patched engine and links it with the functions that `snap.js` needs |
| `snap.js` | Starts, continues, copies and restores an engine |
| `r2a.mjs`, `small.tex` | Many runs from one snapshot after the preamble, in Node |
| `r2w.js`, `r2c.mjs` | The same in a worker in Chromium, Firefox and WebKit |
| `r2b.mjs` | Snapshots between the pages of a book, and an edit that starts from one |
| `runs/` | Output. `r2a.1` to `r2a.5` are the 1,000 runs. `w3b`, `w80b` and `r2a.dirty` are with files copied only when they changed |

The scripts expect the folder of the trial: `h/` for the scripts, `web/` for the engine, `packs/` for the files.
