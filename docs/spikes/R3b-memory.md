# R3b: less memory, and full runs from snapshots

**Almost.** In Chromium and Firefox, a tab needs about a third of the memory that it needed in [R3](R3-core-without-threads.md), and typing is as fast. The largest document is right at the limit of 1 GB. WebKit still goes far over it during full runs.

| Mark | Result | |
|---|---|---|
| A tab stays under 1 GB on all three documents | Chromium: 667, 771 and 1023 to 1035 MB. Firefox: 773 MB (one document). WebKit: 1767 to 2113 MB (one document) | [Almost](#memory) |
| The 555 edits of [S2](S2-texyon.md) still have a median under 50 ms | 4 to 7 ms | Pass |
| A late edit that is not live waits much less | 3 to 4 s instead of 11 to 14 s in the FPGA book, about 9 s instead of 20 s in the others | Pass |

- **Still slow to open:** the first pages take 18 to 32 s. This trial did not work on that.
- **Early edits gain little.** A snapshot saves only what comes before the edit, and a run always goes to the end of the document.
- **Changed references cost a whole run more.** LaTeX reads the `.aux` file at the start of the document, so no snapshot helps.
- **Snapshots need disk space**, 0.6 to 1.4 GB. With less they still work, but fewer are kept.

## What was tested

25 December 2026. The core and engine of [R3](R3-core-without-threads.md) with the changes below, on the machine, browsers, documents and edits of R3. Other programs ran, and up to two browsers at a time. For the thesis and WebKit the load was 5 to 13, so their times are too long. For the FPGA book in Chromium and Firefox it was 2 to 6. Memory in Chromium hardly depends on the load.

"MB" is 1,048,576 bytes, as in the earlier trials, so 1 GB is 1024. It counts the memory of the largest process that belongs to no file, once a second. That process is the whole tab.

## Memory

The largest process at its peak over the 555 edits, in MB, and the median of the second half:

| | R3: peak | Now: peak | Now: median |
|---|---|---|---|
| FPGA book, Chromium | 2083 | **771** | 731 |
| Thesis, Chromium | 1972 | **667** | 606 |
| HoTT book, Chromium | 3205 | **1035** (1023 in another run) | 938 |
| FPGA book, Firefox | 1843 | **773** | 735 |
| FPGA book, WebKit | 2291 | **1767** (1822 and 2113 in others) | 1150 |

**WebKit is not solved.** Between full runs the tab needs 850 to 950 MB. During one it grows by about 30 MB a second, up to 1.8 GB, and shrinks when the run ends. On a quiet computer, opening the same book stayed at 988 MB. So it seems to be something that WebKit frees too late when the processor is busy. Our own objects are at most a part of it: with two thirds fewer of them, the peak only fell from 2113 to 1767 MB. The writing of snapshots, 0.6 GB per run, is what we suspect next. This was WebKit's test version for Linux. **Safari on a Mac has to be measured before R6 relies on this.**

What helped, roughly in order:

| Change | Effect |
|---|---|
| Files stay outside of the workers, in the browser's own file system, and only parts of them are read. Each worker keeps at most 24 MB | 200 to 380 MB |
| The core keeps pages as rtex packs them and unpacks one when it is needed. It also shares tables between runs | The core needs 64 instead of 366 MB (FPGA), 154 instead of 1028 MB (HoTT) |
| Lua cleans up sooner during full runs, and writes its result piece by piece | The engine for full runs peaks at 232 instead of 400 MB, and is 3 to 8% slower |
| One engine is used again for all full runs, and one for the live engine | WebAssembly memory is never given back while the browser still holds the old engine |
| What is no longer needed is freed at once, with `ArrayBuffer.transfer(0)` | About 120 MB in Chromium |
| Hashes of blocks are kept as plain numbers instead of 64-bit objects | 230 MB in WebKit, until the first pages |

Most of what is left cannot shrink much: 193 MB for the live engine, 232 to 334 MB for the one for full runs, and the core.

## Edits

Milliseconds, median / p95 / worst:

| | R3 | Now | Appear live |
|---|---|---|---|
| FPGA book, Chromium | 5 / 16 / 14242 | 5 / 20 / 23726 | 98% |
| HoTT book, Chromium | 4 / 20374 / 30622 | 4 / 21488 / 25457 | 82% |
| Thesis, Chromium, busy computer | 4 / 13 / 21610 | 6 / 30 / 43463 | 98% |
| FPGA book, Firefox | 6 / 19 / 15153 | 6 / 18 / 26248 | 98% |
| FPGA book, WebKit, busy computer | 5 / 13 / 12450 | 7 / 25 / 24347 | 98% |

The worst times are changes of the preamble. They start from nothing, and took longer than in R3 because the computer was busier.

**The HoTT book's p95 is still 20 s.** 96 of its 102 edits that are not live are in the first two thirds or change the preamble, where a snapshot saves little.

## Snapshots of full runs

A full run makes a snapshot every 1.5 s, and one just before the place of the last edit. The next run goes on from the latest one that had not yet read anything that has changed.

- **They are small to make:** 30 to 60 ms each. Only blocks of 4 KB that changed are written, to a file outside of the worker's memory. They are found by hashing all 200 MB, which takes 16 ms.
- **Putting one back** takes 50 to 280 ms.
- **They are exact.** In Node, 46 runs that went on from a snapshot were repeated from the start of the document, 8 of them with the final code. All output files were identical each time, 196 to 519 per run.
- **What a run has read** is recorded per file and position, and also which files were missing. Without the missing ones, the second run wrongly went on from the end, because there had been no `.aux` file.

In the 555 edits, more than half of the full runs still began at the start of the document: 27 of 38 in the FPGA book, 38 of 73 in the HoTT book, 28 of 35 in the thesis. Most of them followed a changed `.aux` file or preamble.

| One word or sentence, then a full run, in Node | From a snapshot | Whole |
|---|---|---|
| FPGA book, near the end (`bnn`, `huffman_encoding`) | 2.4 to 3.8 s | 14 to 16 s |
| Thesis, last chapter | 2.9 s | 29.9 s |
| Thesis, middle | 16 to 20 s | 26 to 32 s |
| HoTT book, last chapters | 9 to 10 s | 22 s |
| HoTT book, first chapter | 19 s | 21 s |

If the edit moves a label or a page number, a run from the start of the document follows, 12 to 38 s.

## Storage

The packages that a document needs take 210 to 250 MB, the snapshots 0.6 to 1.4 GB, and written files up to 100 MB.

- **Limit:** the snapshots get at most half of what the browser still allows the page, and at most 1.5 GB. When it is full, the snapshot with the closest neighbours goes. With 400 MB, 4 to 5 snapshots fit instead of 10 to 14, and all checked runs were still identical.
- **WebKit's test version allows 1 GB** in all, and the edits ran with that. Safari allows up to 60% of the disk since version 17 ([WebKit](https://webkit.org/blog/14403/updates-to-storage-policy/)).
- **Space has to be freed by us.** At first we left that to the browser's clean-up, which came too late: the storage was full after 190 edits, and edits got stuck.

## The core's own tests

Unchanged from R3: natively 245 of 247 pass, as WebAssembly 234 of 237. The same tests fail, for the same reasons.

## For the next tasks

- **R6, changed references:** go on from a snapshot although the `.aux` file changed, if only labels changed that nothing had used before it. That would save most of the second runs.
- **R6, opening:** keep the last pages, the `.aux` files and a snapshot after the preamble between sessions.
- **R6, a preamble in several files:** rtex never finds its prepared engine for it, because it compares the text before and after reading `\input`. So every change of the preamble starts from nothing.
- **R6, WebKit:** find what grows during a full run, on a Mac with Safari.
- **R6, errors:** what happens when the disk is full while a file is written is only half handled. The core then keeps the file in memory, but a snapshot fails.
- **R6, two tabs:** each needs its own files for snapshots, and has to delete those that a crashed tab left.
- **R7:** the page keeps the packed pages of the last layout, 6 to 27 MB. Its own memory for drawing comes on top of the numbers here.

## Not tested

Drawing pages, documents with Biber or Chinese text, sessions of hours, several documents at once, phones, private windows, which may allow little storage, and a slow disk. The HoTT book and the thesis ran in Chromium only. The final code ran in WebKit and Node. The runs in Chromium and Firefox lack its last change, which makes fewer objects when the engine looks up files.

The code and the output are on the branch `r1-prototype`, in `prototypes/r3b-memory`.
