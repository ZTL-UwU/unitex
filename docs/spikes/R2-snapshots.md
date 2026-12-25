# R2: an engine that waits, and snapshots of it

**Pass.** A patch of about 60 lines lets LuaTeX return to JavaScript and go on later. We can copy it while it waits and put the copy back as often as we like.

| Mark | Result | |
|---|---|---|
| Putting a snapshot back takes under 100 ms | Median 13 to 16 ms, slowest 30 ms | Pass |
| 1,000 continued runs give identical pages | All 1,000 PDFs and `.aux` files are the same, and equal those of a run without a snapshot | Pass |

- **An edit near the end of a book** takes 3 to 7 s instead of 12 to 27 s, because the run starts at a snapshot before the edit.
- **Snapshots are large:** 140 to 240 MB each. Only a few fit into a tab, so R6 has to choose their places well or store only what changed.
- **An endless loop still needs a new engine.** The engine returns only between two commands, and a macro that expands forever never gets there. We stop the worker and put the snapshot into a new one.

## How it works

LuaTeX's `main_control` takes one command after the other in a loop. All of its state is global. The patch moves the loop into a function of its own that returns when Lua has called `tex.host_wait()`, and adds a function that goes on. It uses neither shared memory nor JSPI.

A snapshot has:

- the memory up to the end of the heap
- the stack pointer, which is the only global of the module that changes
- the files that were written, and the open files with their positions

Before it goes on, the engine has to forget what it read ahead of its open files, because an edit may have changed them. The patch does that as well.

## What was tested

25 December 2026, with the engine, machine, browsers and documents of [R1](R1-luatex-wasm.md). The short document has 13 pages with `fontspec`, `unicode-math`, `microtype` and `hyperref`. It waits after `\begin{document}`.

## Snapshot after the preamble

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| Runs from one snapshot, all identical | 1,000 | 80 | 80 | 80 |
| Start up to the snapshot | 1.5 s | 2.0 s | 1.9 s | 1.6 s |
| Take the snapshot, 151 MB | 102 to 105 ms | 69 ms | 70 ms | 69 ms |
| Put it back, median / slowest | 14 / 22 ms | 16 / 20 ms | 16 / 26 ms | 16 / 22 ms |
| Put it into a new engine | 46 to 87 ms | 81 ms | 25 ms | 66 ms |
| Rest of the run | 0.7 s | 0.7 s | 0.7 s | 0.6 s |

Node's 1,000 runs were five processes with 200 each. A snapshot also works in an engine that has never run, so it can restart one that crashed.

**Memory:** in WebKit, the process grew from 1.3 to 1.9 GB between 3 and 80 runs. Our test copied every written file each time. Now it copies only those that changed, and the process grew from 1.4 to 1.6 GB. The test itself keeps three engines and up to five snapshots, so these are no figures for a tab. R6 has to measure that.

## Snapshots between pages

The engine waits after every page, and we take a snapshot every 20 pages. In Node, at a load of 3 to 8:

| | FPGA book | HoTT book | Thesis |
|---|---|---|---|
| Pages, snapshots | 263, 14 | 490, 25 | 177, 9 |
| Run without waits | 16.6 s | 18.5 s | 30.7 s |
| Run with waits and snapshots | 20.2 s | 24.0 s | 32.4 s |
| Take one | 158 ms | 128 ms | 146 ms |
| Size | 142 to 232 MB | 142 to 240 MB | 156 to 225 MB |
| Memory that changed since the one before | 15 to 130 MB | 9 to 88 MB | 19 to 95 MB |
| Put one back | 26 to 30 ms | 17 to 20 ms | 17 to 30 ms |
| Going on from the first, middle and last one | Identical | Identical | Identical |

One edit of a word late in each document:

| | FPGA book | HoTT book | Thesis |
|---|---|---|---|
| Starts at page | 201 | 381 | 121 |
| Whole run | 12.1 s | 16.4 s | 26.6 s |
| Run from the snapshot | 3.3 s | 3.1 s | 7.0 s |
| Same as a whole run with the edit | Yes | Yes | Yes |

The snapshot has to be from before the engine reached the edit. TeX reads a file line by line, so we compare the position in the open file with that of the edit.

These are corrections in the background. The paragraph in view comes from rtex, which is R3's question.

## For R6

- **Few snapshots:** one after the preamble, one shortly before the caret, and perhaps one or two more. Storing only changed blocks of 4 KB would save half or more, at the cost of comparing the memory.
- **Keep a copy of the preamble's snapshot outside the engine's worker.** Whoever stops the worker loses what is in it.
- **Copy only files that changed** when putting a snapshot back.
- **Wait only between commands of the document itself.** Lua code that runs TeX from inside, with `tex.runtoks`, has a loop of its own.
- An edit changes the `.aux` file, so numbers and references may need a second run, as always.

## Not tested

Snapshots between pages in browsers, snapshots stored on disk, or used with another version of the engine, and documents that read or write files through Lua. We did not stop a real endless loop. We only showed that a new engine goes on from a snapshot.

The code and the output are on the branch `r1-prototype`, in `prototypes/r2-snapshots`.
