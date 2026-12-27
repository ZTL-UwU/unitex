# R11: realtime-tex, Texyon and native LuaLaTeX

| Mark in Chromium, 555 edits each | Thesis | FPGA book | HoTT book | Result |
|---|---:|---:|---:|---|
| Median under 100 ms | 13 ms | 13 ms | 13 ms | Pass |
| p95 under 300 ms | 27 ms | 30 ms | **362 ms** | **Fail** |
| Tab under 1,024 MB | 968 MB | 975 MB | **1,183 MB** | **Fail** |
| No crash in 500 edits | 0 | 0 | 0 | Pass |

**Defer R12.** Keep realtime-tex for LuaLaTeX and keep Texyon available. HoTT went over the memory limit even before the first edit. Of 555 answers, 28 took at least 300 ms, one too many. Seven HoTT pages also [differed from native LuaLaTeX](#do-the-pages-agree). Texyon alone would [leave out some maths](S2-texyon.md#missing-text).

## What an edit costs

Milliseconds to the first changed pages or a displayed error for that edit. “Pages only” includes the wait for valid pages after a half-typed command. An edit counts as live if its own paragraph update reached the page before a full layout.

| Document | Answer, median / p95 / worst | Pages only, median / p95 / worst | Live pages | Errors first |
|---|---:|---:|---:|---:|
| Thesis | 13 / 27 / 36,288 | 13 / 374 / 36,288 | 480 (86.5%) | 61 |
| FPGA book | 13 / 30 / 14,672 | 13 / 385 / 14,672 | 482 (86.8%) | 57 |
| HoTT book | 13 / 362 / 33,206 | 13 / 625 / 33,206 | 458 (82.5%) | 65 |

- **Which key got the error matters.** The previous timing script counted an error for every key still waiting. That would give HoTT a p95 of 142 ms. Four keys would get credit for a later key's error. Here an error answers only its own revision.
- All 16 slow answers in the FPGA book followed preamble, section or page break changes. In HoTT 13 came from typing and deleting words.

[Texyon 0.4.0 in S2](S2-texyon.md#555-edits), bitmap mode, including painting. No crashes. Two thesis runs were shorter. The warm-up moves the wait to when the cursor arrives at a new place.

| Document | Median / p95 / worst, ms | p95 after warm-up |
|---|---:|---:|
| Thesis | 43 / 10,120 / 19,079 | 91 ms |
| FPGA book | 42 / 253 / 5,486 | 145 ms |
| HoTT book | 26 / 114 / 5,454 | 38 ms |

## Opening and memory

Seconds to the first three pages and to settled references, medians of three cold starts. Memory in MB, the highest while opening, the peak from the first edit until the last build settled, and about three seconds later with the document still open.

| Document | First / settled | Opening | Edits | After |
|---|---:|---:|---:|---:|
| Thesis, 177 pages | 3.6 / 81.1 | 968 | 942 | 820 |
| FPGA book, 263 pages | 3.9 / 46.1 | 929 | 975 | 913 |
| HoTT book, 490 pages | 4.8 / 103.8 | **1,038** | **1,183** | 975 |

HoTT exceeded 1,024 MB on all three starts, once by just 0.4 MB. Its editing peak was 20 MB above the earlier 1,163 MB.

**Texyon 0.4.0**, one measured cold start per document with the current driver, [S2's inputs](S2-texyon.md#what-was-tested) and locally cached packages. We also recorded proportional set size (PSS) at the first preview, as in [S2](S2-texyon.md#memory).

| Document | First pages, S2 / now | Settled now | PSS after first build, S2 / now | Peak anonymous MB now |
|---|---:|---:|---:|---:|
| Thesis | 23.7–24.2 / 25.7 s | 105.3 s | 886 / 825 MB | 803 |
| FPGA book | 7.4–7.9 / 8.5 s | 24.6 s | 827 / 797 MB | 798 |
| HoTT book | 7.9–8.1 / 9.5 s | Cover errors | 946 / **1,137 MB** | **1,120** |

First pages took about 1 to 2 s longer. HoTT stopped at 490 pages with the same cover errors. S2's PSS peaks over the edits were 1,034, 952 and 1,076 MB respectively. We did not repeat the edits with Texyon.

**68 edits in the FPGA book.** One word, formula and paragraph per place, one place per third, plus a preamble change and its undo. Both browsers showed 58 edits live and neither crashed. The Linux WebKit came from the installed Playwright image.

| Browser | Answer, ms | Pages only, ms | Opening / edits / after, MB |
|---|---:|---:|---:|
| Firefox 162 | 17 / 60 / 17,935 | 17 / 386 / 17,935 | 928 / 957 / 783 |
| WebKit 27.2 | 15 / 31 / 14,820 | 15 / 402 / 14,820 | **1,209 / 2,086 / 1,816** |

## Do the pages agree?

After edit 555 all three documents converged. The 930 raw page lists, 930 assembled preview pages and 29 `.aux` files matched clean builds of the edited sources. So did the PDF text (`pdftotext -layout`) and every pixel at 96 dpi (`pdftoppm`).

**Native LuaLaTeX** (LuaHBTeX 1.24.0, TeX Live 2026) gave the same page counts. The text matched exactly in the thesis and the FPGA book. In HoTT it differed on 7 of 490 PDF pages (85, 195, 196, 205, 207, 276 and 387). Pages 207, 276 and 387 also differed at 96 dpi. We do not know why. We used the same final sources with shell escape off and repeated the builds with BibTeX and MakeIndex until the references and index settled.

## How to repeat it

26 December 2026. Linux, Ryzen 9 8945HS, 16 threads, 30 GB. Headless Chromium 161, one browser at a time. One-minute load average 1.7 to 7.3 in Chromium. The rtex tests leave out the editor, [painting](../RTEX_MIGRATION.md#pages), internet downloads and session setup. No Safari or phones.

- At `7109cca`, run `bun install`. Use Vite and Playwright with [the driver's test server](../../packages/compiler-rtex/test/texlive-files.ts) and a fresh profile per start. The worker requests for `host.wasm` and `core.wasm` went to the installed release `0.0.11-unitex.4`. The host and bundle manifest hashes matched [the pins](../../packages/compiler-rtex/src/pinned.ts), `a2021d29…` and `77fda76f…`.
- Use [S2's documents](S2-texyon.md#what-was-tested) with [R1's changes](R1-luatex-wasm.md#what-was-tested). For HoTT replace the last `\input{main}` of `hott-online.tex` with the contents of `main.tex` and call it `hott-flat.tex`. Load the project through a temporary worker and stop it before opening the session. Time from the first compile request.
- Run `bench` in `prototypes/r3b-memory/harness/bench.js` on branch `r1-prototype` with seed 8, one run per document. Use the driver's `update` and `compile`, cancelling unfinished work on the next edit. Use 120 ms between keys, 400 ms between jobs and a viewport of pages 1 to 3. Wait for settlement at each of nine places. Ignore empty previews. Count the first nonempty update or completion, which can precede the exact paragraph. Use the 528th time in ascending order for p95.
- As in [R3b](R3b-memory.md#what-was-tested), sample the largest tab process's anonymous resident memory once a second. One MB is 1,048,576 bytes. Short peaks can be missed.
- In a Vite transform, log successful paragraph updates and layouts by revision. After convergence read the layout PDF and hash the page lists and auxiliary files in the worker. Export would run a clean build. Merge the page updates in the tab and compare the lists, overlays, PDF page numbers, links and destinations, ignoring version numbers. Compare with a fresh profile on the same final files with snapshot reuse disabled.
