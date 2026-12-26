# R3: rtex's core without threads, in WebAssembly

**Pass.** realtime-tex's core (rtex) runs as WebAssembly without threads, in Chromium, Firefox and WebKit. An edit takes 4 to 6 ms at the median. Memory and the edits that wait for a full run are the open problems.

| Mark | Result | |
|---|---|---|
| The core passes its own tests | 234 of the 237 that apply, 7 of which skip themselves. [The other three](#its-own-tests) don't point to a problem of our version | Pass |
| The 555 edits of [S2](S2-texyon.md) have a median under 50 ms | 4 to 6 ms on all three documents | Pass |

- **Too much memory:** the tab needs 1.8 to 3.2 GB at the peak, against R11's mark of 1 GB. We know [what uses most of it](#memory) and expect that it can shrink, but have not shown it.
- **p95 fails on the HoTT book:** 18% of its edits wait about 20 s for a full run, because rtex does not trust its live version of some paragraphs. R11 wants a p95 under 300 ms on all three.
- **Opening a document is slow:** the first pages come after 15 to 36 s, against 7 to 24 s with Texyon. The [snapshots of R2](R2-snapshots.md) are not connected yet.
- **We have to change rtex** where [it does not understand a document](#limits-of-rtex). The HoTT book did not work at all before.

## What was tested

25 December 2026. rtex 0.0.11 (`5837ebc`), the engine of R2, and the machine, browsers and documents of [R1](R1-luatex-wasm.md). Other programs ran, at a load of 1 to 6. The 555 edits have the same places, order and pauses as in S2.

An edit ends when every paragraph that it touched, added or removed has reached the page's thread. **Painting is not included**, because nothing draws rtex's pages yet. S2's times for Texyon include it.

## Compared with Texyon

Milliseconds, median / p95 / worst, in Chromium. Texyon in bitmap mode without the warm-up, from S2.

| | rtex | Appear live | Texyon 0.4.0 |
|---|---|---|---|
| FPGA book | **5 / 16** / 14242 | 98% | 42 / 253 / **5486** |
| HoTT book | **4** / 20374 / 30622 | 82% | 26 / **114** / **5454**, but the maths is missing |
| Thesis | **4 / 13** / 21610 | 98% | 43 / 10120 / **19079** |

- **A new place costs nothing.** The first edit there takes 5 to 16 ms at the median. Texyon needs 0.6 s in the FPGA book and 10 s in the thesis, and a warm-up to hide it.
- **Edits that are not live wait for a full run.** That is every change of the preamble, about half of the new sections and page breaks, and what rtex does not trust. They take 8 to 31 s.
- With Texyon's warm-up, p95 is 145, 38 and 91 ms.

| | rtex: first pages | rtex: references settled | Texyon: first pages, references undefined |
|---|---|---|---|
| FPGA book | 15 to 18 s | 41 to 48 s | 7.4 to 7.9 s |
| HoTT book | 24 to 36 s | 105 to 139 s | 7.9 to 8.1 s |
| Thesis | 23 to 26 s | 65 to 74 s | 23.7 to 24.2 s |

These start without any `.aux` file. With those of the last session, one run should be enough.

## In every browser

FPGA book, 255 pages, milliseconds:

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| All 555 edits | 5 / 28 / 17283 | 5 / 16 / 14242 | 6 / 19 / 15153 | 5 / 13 / 12450 |
| Those shown live | 5 / 24 / 146 | 5 / 13 / 125 | 6 / 15 / 145 | 5 / 12 / 120 |
| Type a word | 5 / 17 / 42 | 5 / 11 / 18 | 5 / 11 / 77 | 4 / 10 / 21 |
| Maths | 7 / 35 / 146 | 7 / 18 / 32 | 7 / 16 / 34 | 7 / 14 / 29 |

About 10% of the edits show an error for a moment. All of them are half-typed commands, such as `\bet` before `\beta`.

## How it works

rtex has a thread for the live engine, one for full runs, and talks to LuaTeX processes through pipes.

- **Threads:** the engine's thread became a function that does one step. The one for full runs became an `async` function that the session polls. Natively, both are still threads. The change to the core has about 800 added lines, almost half of them in one new file for processes.
- **Processes:** starting a program, waiting for it and reading its output go through one module with a few functions that JavaScript provides. LuaTeX runs as an engine of R2 that returns while it waits.
- **Files:** the core and the live engine share one file system in memory, without copies.
- **Two workers.** One has the core and the live engine, so an edit is an ordinary function call. Full runs are in the other, in slices of 20 ms, and exchange only changed files with the first. There is no shared memory, so pages need no cross-origin isolation.
- **Endless loops:** the engine calls JavaScript after every 1,000 commands, and also from Lua. A run that takes too long is ended there. A macro that expands forever is caught too, which R2 could not do.

The core has 3.2 MB, 1.2 MB compressed. The engine has 2.3 MB compressed with `gzip`.

BibTeX, MakeIndex and `kpsewhich` were native programs in Node, and their recorded results in the browsers. R8 makes them WebAssembly.

## Its own tests

rtex's core has 247 tests. Natively, 245 pass, before and after our change. Two fail because this computer has no Biber.

| As WebAssembly | |
|---|---|
| Pass | 234, of which 7 skip themselves for lack of fonts, packages or Biber, natively too |
| Fail for lack of Biber, natively too | 2 |
| Cannot run in our test runner | 1. It blocks the engine until the test writes a file, which needs two threads |
| Left out | 10: four races between threads, four about Unix, and two about processes that die or are missing |

## Memory

The largest process, which is the whole tab, in MB:

| | Peak | Median of the second half |
|---|---|---|
| FPGA book, Chromium | 2083 | Not recorded |
| FPGA book, Firefox | 1843 | Not recorded |
| FPGA book, WebKit | 2291 | 1631 |
| HoTT book, Chromium | 3205 | 2599 |
| Thesis, Chromium | 1972 | 1381 |

| Known parts | FPGA book | HoTT book | Thesis |
|---|---|---|---|
| The core | 366 | **1028** | 200 |
| Live engine | 193 | 193 | 193 |
| Engine for full runs | 134 to 161 | 134 to 161 | 134 to 161 |
| Files, twice | 218 | 379 | 308 |

The rest is JavaScript's garbage and the result of a full run, 20 to 45 MB each time.

- **The core's memory is there from the first layout** and does not grow over 555 edits. WebAssembly memory never shrinks, so this is the peak of taking in one full run. Reading that result piece by piece should help most.
- **The files are twice in memory**, once per worker, and complete. Fetching only what is read, and keeping it outside of the workers, saves most of it.

## Limits of rtex

| Found with the HoTT book | State |
|---|---|
| A macro that defines theorems, `\newtheorem{#1}`, was taken for a theorem called `#1`. Every full run then had errors, and the document never settled | Fixed in our version, with a test |
| `\begin{document}` in an included file: no pages, nothing live | Not fixed. We measured with a merged main file. **R6 needs this** |
| Its `\part` command sends TeX into an endless recursion when rtex warms up the live engine after a full run. The engine ends, and rtex starts a new one, natively too | Harmless, but costs 1 to 2 s |
| 18% of the edits are not live | See below |

rtex compares its live version of a paragraph with the last full run and does not show it if they differ. In the HoTT book that is often a difference of 0.001 pt in the glue, or a paragraph with another font at that place. This keeps the pages right. The driver could show such a paragraph at once and mark it as provisional.

## For the next tasks

- **R4:** Firefox warns about the old form of WebAssembly exceptions, as in R1. Emscripten's loader needs small patches to start an engine without waiting.
- **R6:** memory first. Then snapshots for full runs and for opening, `\begin{document}` in included files, and provisional paragraphs.
- **R6:** the live engine starts again after every full run that changes the bibliography or the preamble. That blocks the core for 1 to 2.4 s, up to 5.9 s once in the HoTT book, and an edit then has to wait.
- **R7:** the page's data has 6 to 22 MB for a whole layout. Send only pages that changed.
- **R11:** measure with painting, and compare the live pages with the PDF. Nobody has checked rtex's glyph positions here yet.

## Not tested

Painting, documents with Biber or Chinese text, sessions of hours, several documents at once, phones, and a slow computer. The HoTT book and the thesis ran in Node and Chromium only. Each browser and document ran once.

The code and the output are on the branch `r1-prototype`, in `prototypes/r3-core`.
