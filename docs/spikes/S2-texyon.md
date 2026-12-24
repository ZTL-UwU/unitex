# S2: Texyon as the live LaTeX preview

**Fail.** Texyon 0.4.0 misses the mark on speed at p95 and, narrowly, on memory. It also leaves text out of the live pages with some common fonts. Most of the speed problem has a workaround.

| Mark, for 100+ pages | Bitmap mode: FPGA book, HoTT book, thesis | |
|---|---|---|
| Median under 100 ms | 26 to 43 ms | Pass |
| p95 under 300 ms | 253 ms, 114 ms and **10.1 s** | **Fail** |
| The same with the [warm-up](#warm-up) below | 145 ms, 38 ms and 91 ms | Pass |
| Tab under 1 GB | Peaks of 0.95, **1.08** and **1.03 GB** | **Fail**, narrowly |
| No crash in 500 edits | None in any run | Pass |

- **Blocker:** the live pages leave out every character of a TeX virtual font. With `times`, `helvet`, `mathptmx`, `mathpazo` or `newtxmath`, text or maths is simply blank. The exported PDF is right. See [Missing text](#missing-text).
- **Recommendation:** build C8 with bitmap mode, the warm-up, and the PDF as the fallback when Texyon says that it could not draw something. Do not make Texyon the only LaTeX preview. Ask upstream for virtual fonts before a release.

## What was tested

24 December 2026, `@texyon/wasm` 0.4.0, headless Chromium 161 and Firefox 162, Linux 7.3. AMD Ryzen 9 8945HS, 16 threads, 30 GB of memory. Other programs ran all the time, so every run has its load average in the recorded output, mostly 1 to 5. The page window was 900 by 1000 pixels at a scale of 4/3.

| Name | Document | Commit | Licence | Pages |
|---|---|---|---|---|
| Thesis | [thowell/thesis](https://github.com/thowell/thesis), robotics, many `pgfplots` figures, BibTeX | `5f76f744` | CC BY 4.0 | 177 |
| FPGA book | [KastnerRG/pp4fpgas](https://github.com/KastnerRG/pp4fpgas), listings and figures, BibTeX | `7260b099` | CC BY 4.0 | 263 |
| HoTT book | [HoTT/book](https://github.com/HoTT/book), maths, BibTeX, index | `578b85cc` | CC BY-SA 3.0 | 500 |

The FPGA book has one line changed, because [`pdfcomment` breaks incremental builds](#packages-that-break-it). All three got the `.bbl` file of a XeLaTeX build. The HoTT book has errors on its cover pages in XeLaTeX too.

One run is 555 edits at nine places, three each early, in the middle and late. It types words and maths at one key per 120 ms, deletes, adds and removes paragraphs, sections and page breaks, and changes the preamble. Times are from the key to the first task after the browser painted the page. The engine does one compile at a time and later keys wait for it.

The code is on the branch `s2-prototype`, in `prototypes/s2-texyon`, with the output of every run.

## Speed

### Start and first build

| | Engine ready | Package index | First build, 3 runs | XeLaTeX, one pass |
|---|---|---|---|---|
| Thesis | 0.3 s | 0.3 to 0.4 s | 23.7 to 24.2 s | 26.3 to 26.6 s |
| FPGA book | 0.3 to 0.4 s | 0.4 s | 7.4 to 7.9 s | 5.9 to 6.1 s |
| HoTT book | 0.3 to 0.4 s | 0.3 to 0.4 s | 7.9 to 8.1 s | 4.7 to 4.9 s |

- **The first visible page takes as long as the whole first build.** Texyon ignores the viewport on the first compile. A thesis author sees nothing for 24 seconds.
- These times leave out downloads: 17.1 MB for the engine, 10.6 MB for the starter pack and about 9 MB of packages per document. They came from a server on the same machine. The first visit with packages from Texyon's site took 52 s for the thesis.
- SVG mode takes about a second longer.

### 555 edits

Milliseconds, median / p95 / worst.

| | Runs | All edits | Each run, median / p95 |
|---|---|---|---|
| FPGA book, bitmap | 3 | **42 / 253 / 5486** | 34 / 233, 45 / 533, 45 / 178 |
| HoTT book, bitmap | 3 | **26 / 114 / 5454** | 29 / 202, 26 / 327, 25 / 40 |
| Thesis, bitmap, two of the runs with 189 edits | 3 | **43 / 10120 / 19079** | 42 / 10120, 53 / 9300, 37 / 14236 |
| FPGA book, SVG | 3 | 130 / 378 / 6067 | 124 / 228, 141 / 843, 129 / 270 |
| Thesis, SVG, 189 edits | 1 | 112 / 272 / 16043 | |

The HoTT book's times are a little too good, because its live pages lack the maths.

By kind, bitmap mode:

| | FPGA book, 3 runs | Thesis, 3 runs |
|---|---|---|
| Type a word | 39 / 276 / 2019 | 42 / 10721 / 18116 |
| Delete | 36 / 80 / 1012 | 41 / 9759 / 17094 |
| Maths | 50 / 181 / 856 | 43 / 485 / 9986 |
| Add a paragraph | 46 / 728 / 2015 | 44 / 103 / 19079 |
| Remove it | 35 / 80 / 83 | 40 / 86 / 95 |
| Add a page or section, which moves all later pages | 49 / 1369 / 1839 | 52 / 17773 / 17773 |
| Remove it | 51 / 79 / 80 | 43 / 93 / 93 |
| Preamble | 2360 / 5486 / 5486 | 10061 / 16050 / 16050 |
| Early pages | 34 / 93 / 1039 | 28 / 179 / 846 |
| Middle pages | 38 / 95 / 1389 | 75 / 9759 / 11831 |
| Late pages | 56 / 501 / 2019 | 42 / 15171 / 19079 |
| **First edit at a new place** | **629 / 2015 / 2019** | **9986 / 19079 / 19079** |

What happens to later pages does not matter, because Texyon stops after the visible page. What matters is the place. Texyon keeps checkpoints near the last edit. The first edit elsewhere starts at an older one and typesets everything from there. Keys typed meanwhile wait.

### Warm-up

When the cursor moves, the driver can add a space at the end of the line in Texyon's copy of the text. TeX drops such spaces, so the pages stay the same, but the engine makes its checkpoints there before the first key.

| | Edits | First edit at a place | The warm-up itself |
|---|---|---|---|
| FPGA book, 3 runs | 37 / **145** / 5104 | 38 / 103 / 143 | 641 / 2129 / 2593 |
| HoTT book, 1 run | 26 / **38** / 4787 | 27 / 72 / 72 | 361 / 937 / 937 |
| Thesis, 3 runs | 36 / **91** / 15989 | 40 / 59 / 59 | 9831 / 17088 / 17088 |

This moves the wait, and does not remove it. Someone who clicks and types at once in the thesis still waits 10 to 17 seconds. Preamble edits also stay slow.

### The rest of the document

After the visible page, `continueTail()` typesets the rest in pieces. A piece cannot be interrupted. It takes 0.17 to 0.21 s at the median, but up to 6.7 s in the thesis. The rest of the document takes up to 9 s in the books and 39 s in the thesis.

So wait for a pause in typing before continuing. With a pause of 0.3 s, p95 in the FPGA book was 633 ms. With 1.5 s it was 178 to 533 ms.

### Other setups

FPGA book, bitmap mode, 189 edits a run. The runs differ in their places, so compare rows by the same run.

| | Median / p95 of each run |
|---|---|
| Browser on 40% of one core, first build 3.5 times slower | **158 / 838, 229 / 5949, 228 / 5051** |
| Firefox | 44 / 279, 60 / 1959, 79 / 1384 |
| Two device pixels per CSS pixel | 50 / 267 |
| `LiveText` instead of whole files | 31 / 208 |
| Chromium's 4x CPU slowdown | 38 / 267, 57 / 1593, 68 / 1399 |

**Chromium's 4x slowdown does not test Texyon.** It slows the page but not workers, and the engine's own times did not change. The first row limits the whole browser instead. On such a machine the median misses the mark too.

## Memory

The renderer process (proportional set size), in MB, over a run.

| | After the first build | Mean, second half | Peak | WASM memory, start to end |
|---|---|---|---|---|
| FPGA book, bitmap, 3 runs | 827 | 889 | 941 to 952 | 382 to 473 |
| Thesis, bitmap, 3 runs | 886 | 944 to 986 | 955 to **1034** | 423 to 532 |
| HoTT book, bitmap, 3 runs | 946 | 1028 to 1033 | **1069 to 1076** | 394 to 504 |
| FPGA book, bitmap, 2 device pixels, 1 run | 902 | 1106 | **1124** | 416 to 532 |
| FPGA book, SVG, 3 runs | 1025 | 1617 to 1878 | **1694 to 1962** | 526 to 591 |

- **Bitmap mode** grows by 60 to 100 MB, mostly in the first 250 edits, then slowly. WASM memory never shrinks.
- **The warm-up** did not change the averages much, but single peaks reached 1.02 GB in the FPGA book and 1.14 GB in the HoTT book.
- **SVG mode** kept growing in every run. The SVG text alone is 74 MB for the FPGA book and 113 MB for the thesis, where one page has 21 MB.
- The page around it was minimal. Our editor comes on top.

## Which mode

**Bitmap.** SVG misses the median, because the browser needs about 80 ms to paint a page, against 1 ms for a bitmap. It also needs up to twice the memory. SVG in an `<img>` was as fast as bitmaps, 42 / 286 ms, but reached 2.4 GB.

## Missing text

Texyon's drawing code does not support TeX's virtual fonts, in 0.4.0 or in the newest commit (`028b89ef`, 22 December). A character of such a font is skipped. TeX's own work is right, so page breaks and the exported PDF are right too.

| Live pages | Tested packages and classes |
|---|---|
| **Text or maths missing** | `times`, `palatino`, `helvet`, Courier, `mathptmx`, `mathpazo`, `newtx`, `newpx`, `txfonts`, `fourier`, `eulervm`, `mathdesign` |
| Fine | Default fonts, T1 encoding, `amssymb`, `stix2`, `kpfonts`, `libertinust1math`, `cmbright`, `tgtermes`, `unicode-math`, `ctexart`; the classes IEEEtran, acmart, llncs, elsarticle, REVTeX, beamer, memoir, KOMA-Script, amsart with their own defaults |

The HoTT book uses such a font, so its live pages show sentences with holes where the maths should be.

Texyon says so, but not as a diagnostic. `RunReport.messages` has `the renderer approximated: incomplete-classic-font-resources (25)`. `stats.unsupportedPages` counts the pages, but it also counts harmless cases: beamer reported `dvipdfmx:catch_phantom` and looked right.

## Compared with XeLaTeX

| | Pages, Texyon's PDF and XeLaTeX's | Pages with no pixel different at 50 dpi | The others |
|---|---|---|---|
| Thesis | 177, 177 | 172 | No clear difference |
| FPGA book | 263, 263 | 261 | The date, and text that our own test had typed |
| HoTT book | 500, 500 | 495 | No clear difference |

- We also compared pictures of 14 live pages. In the thesis and the FPGA book they looked the same as XeLaTeX's. In the HoTT book the maths was missing.
- **Before references settle, the live document is shorter:** 172, 255 and 490 pages. See [References](#references).

### Export

| | First export | PDF |
|---|---|---|
| FPGA book | 26.0 s, 3 passes. Again without a change: 9.6 s | 2.8 MB |
| HoTT book | 20.1 s, 2 passes | |
| Thesis | 32.8 s, 1 pass, after references had settled | |

The PDF has selectable text. `pdftotext` finds the same words in the FPGA book as in XeLaTeX's PDF, except for the two differences above. The live preview stands still during an export.

## Interface

| Question | Answer |
|---|---|
| Only changed pages | Yes. Unchanged pages keep their object. An edit on page 19 with the viewport on it changed 16 pages and typeset 20. |
| `version` | Fits ours: it changes with the page and never repeats. Undo gives new versions, also for pages that look as before. |
| Page count | During the first part, the old count stays and is wrong if pages were added. It settles in the last pieces of the tail. This is what our `pageCount` and `complete` say. |
| `commands()` | 52,971 commands in 69 ms, 40,000 of them internal. 6,718 have only letters. `\section` and `\includegraphics` report 0 arguments, so completion needs its own list for common commands. |
| Jumps | Of 200 lines in several files, 174 had a place on a page. All led back to the right file and 167 to the same line. About 1 ms. |
| Whole text or edits | **Whole text is good enough.** Handing over a 58 kB file costs 0.2 ms, 1 MB costs 0.8 ms and 4 MB costs 2.8 ms. `LiveText` needs 0.2, 0.6 and 2.1 ms. `FileChange` can stay as it is. |
| `cancel()` | **Stops nothing in the browser.** Asked after 0.3 s, it was answered after 7.0 s, when the compile had finished normally. The worker cannot read the message earlier. |
| `close()` | The same: with an endless document, neither ever answers. |

## Errors and crashes

- **Broken input** is harmless. An unknown command, open braces, environments and maths, a wrong `\end` and a half-typed `\begin` showed a page in 13 to 23 ms (the first one 0.4 s) and the good page came back in about 20 ms. The page count can drop meanwhile, to 396 of 490 at worst.
- **A missing `\input` file** aborts the compile. The old pages stay. If there are none, there is no preview at all.
- **`outcome` can say `warnings` for an aborted compile.** Read `aborted` and the diagnostics.
- **Endless recursion, too much memory, `\input` of itself, `\write18` and piped input** end in a clean abort within 0.6 s, and the engine still works.
- **An endless loop or endless pages never end.** Texyon gives no handle on its worker. Running Texyon inside a worker of our own and ending ours works in Chromium and Firefox. A new engine built a small document 0.3 s later.
- **A damaged image can kill the engine.** A PNG with absurd dimensions gives `TexyonError: unreachable`, and so does every later call. `close()` and a new engine work. Other damaged images give a normal error.
- **A deleted `.tex` file stays visible to the engine.** `\input` of it kept working through four more compiles, two of them with an edit before it. Deleted images are noticed.
- **A changed image starts over:** 7.6 s for the FPGA book, and references are lost again.

### Packages that break it

`pdfcomment` in the original FPGA book loads `soulpos`, which keeps a file open for reading. Texyon cannot make checkpoints while a file is open, so every key typesets all 260 pages: 5.1 s at the median and 9.9 s at p95, over 51 edits. Any package that keeps a file open should do the same. We found no warning about it. `stats.shipouts` close to the page count after each small edit is the sign.

## References

A compile does not read the `.aux` file that the one before wrote. The first build leaves every reference and citation undefined, and typing does not fix it. What does:

- **A nudge:** adding a comment line before `\begin{document}`. In the FPGA book the visible page came after 0.5 s and the whole book after 7.9 s, with no undefined references.
- **`exportPdf()`**, which runs the passes itself.
- **`.aux`, `.toc` and `.out` files of an earlier build** as project files. The first build then has everything. Texyon does not hand out its own `.aux` files, so these must come from a local or server build.

## Bibliography and index

Texyon runs no BibTeX, Biber or MakeIndex. It reads `.bbl` and `.ind` files if the project has them. The samples say `No file main.bbl` and `No file main.ind`.

| | In the browser | Plan |
|---|---|---|
| A `.bbl` or `.ind` in the project, or from the last local or server build | Works | First version. Always prefer a file from a real build that fits the sources. |
| BibTeX | **Works.** 367 kB, 148 kB compressed, 16 to 37 ms a run | First version, in C8 |
| MakeIndex | Not tried. A small C program, so the same way should work. | Later. Until then the index comes from a local or server build. |
| Biber | Exists: Perl and Biber 2.22 as WASM from [TeXlyre](https://github.com/TeXlyre/texlyre-busytex-build), about 13 MB compressed, AGPL. Not run by us. | Local or server build. Its version must match `biblatex` in the bundle, and the AGPL needs the same care as Texyon. |

**How BibTeX works here:**

1. We built it from Texyon's own Rust port, `crates/engine_bibtex`, which is MIT. The `.bbl` files are the same, byte for byte, as TeX Live's for all three documents, with 207, 65 and 121 entries. Styles come from the bundle.
2. BibTeX needs the citations from the `.aux` file, which Texyon does not hand out. One line in front of the main file makes LaTeX print them into the log at the end of a build. This worked for the FPGA book, but it is a workaround.
3. Give Texyon the `.bbl` as a file (0.2 s), then nudge it (8.5 s for all pages).
4. Run it again only when the citations, the style or a `.bib` file change.

**Ask upstream** for a way to read files that the engine wrote. It would replace step 2 and serve MakeIndex and Biber too.

### What LibrePaper does

[LibrePaper](https://github.com/LibrePaper/librepaper) is MIT. We read its Texyon integration (pull request 157, merged on 18 December) and copied nothing.

- It does not get the citations from Texyon. A second, complete XeLaTeX in WASM runs first and writes the auxiliary files. BibTeX, Biber and MakeIndex run on those as WASM.
- The `.bbl` and `.ind` files go to Texyon as project files. They are reused while the citation commands and `.bib` files stay the same. It finds the commands by searching the source, so a citation command with a computed name is missed.
- When the bibliography changes, it runs an export to settle the references.
- It continues with the tail after 30 ms. On our documents that would be too soon.
- It gets at Texyon's worker to end it, which the public package does not offer.

The second XeLaTeX is the general answer, but it costs another engine's download, memory and build time. Printing the citations is enough for BibTeX.

## Packages and self-hosting (B4)

- **From npm:** `texyon_wasm.wasm` (17.1 MB, 9.3 MB compressed) and `texyon-pack.tar.gz` (10.6 MB). The pack covers the standard and `ams` classes and packages, `geometry`, `hyperref`, `graphicx`, `xcolor`, basic TikZ, `booktabs`, `enumitem`, `caption`, `listings` and the default fonts. It lacks `natbib`, `biblatex`, `fontspec`, `babel`, `cleveref`, `microtype`, `siunitx` and `pgfplots`.
- **From the bundle:** one file of 1,929,938,955 bytes, read in ranges. First the header and the index, then one range per file. Our documents needed 79 to 121 requests and 8.3 to 9.0 MB. Files that were read stay in the browser's cache.
- **Our own address works.** All measurements used a small server of ours that fetches and stores ranges.

| Package server | What happens |
|---|---|
| Ours, 100 ms slower per request | Works. Each file is a blocking request, one after the other: `siunitx` took 0.7 s instead of 0.2 s. |
| Down, 404, or 200 instead of 206 | The engine starts with the pack only. The failure is one log line, never an error. |
| Goes down after the index | The pack still works. Packages that were not read before are "not found". |
| Second visit | Packages from the cache work before the index arrives. |

- A package that does not exist, one that is not in the pack and one that could not be fetched look the same: ``File `x.sty' not found``. Only the log line about the index tells them apart.
- A compile before the index has arrived is `provisional`. `onRecompileNeeded` then asks for another.
- **B4 must** answer ranges with 206, pass on exact lengths, share one upstream request between users, and allow caching for good, since the address names the version. Do not compress ranges.

## Samples

- **As expected:** the article, multi-file, BibTeX, XeLaTeX, warning and Biber samples have the manifest's page count. Citations stay undefined and the Biber sample's bibliography is empty, because there is no `.bbl`.
- **`latex-index`:** one page instead of two, because there is no `.ind`.
- **`latex-images`:** the preview works, the export fails on `diagram.pdf`. XeLaTeX fails on the same file, so this is the sample's PDF.
- **`latex-cjk`:** fails, because system fonts such as "Noto Sans CJK SC" do not exist in the browser. Fonts work by file name, from the bundle or the project. `ctexart` and `xeCJK` without a font setting work and use Fandol from the bundle. XeLaTeX on this machine has no `xeCJK` to compare with.
- **`latex-engine-lualatex`:** errors, in XeLaTeX too.
- **Diagnostics:** severity, file, line and message match the manifest in every error sample but one. For `latex-error-missing-image`, "not found" is a warning, and the error on that line says "Unable to load picture or PDF file".

## For C8

1. Run Texyon inside a worker of our own. End it for `close()`, a timeout or an endless document.
2. Use bitmap mode, and keep one compile running and one waiting. Do not kill the worker to cancel, because that costs a first build.
3. Always pass the viewport. Start the tail after 1.5 s without an edit. Until the scheduler [stops compiles in the tail](#changes-needed), this delays the next edit instead.
4. Warm up when the cursor moves to another place and stays there.
5. After the first build, and after a pause when labels, sections or citations changed, nudge the document once so that references settle.
6. Watch `messages` for `incomplete-classic-font-resources`. Then tell the user and offer the PDF.
7. Open a new engine when a text file is deleted or renamed, when a call rejects with `unreachable`, and accept a full rebuild when an image changes.
8. Take `ok` from `aborted` and the error diagnostics, not from `outcome`.
9. Put BibTeX beside Texyon, in the same worker.
10. Show progress during the first build. It can take half a minute.

## Changes needed

Checked against `main` at `64001e9`.

**`packages/compiler-api`:**

1. **The scheduler must not wait for the tail.** This is the important one. It starts the next compile after `done`, and `done` means that the whole document was built. With Texyon, an edit would then wait for the pause plus the rest of the document, up to 9 s in the books and 39 s in the thesis. The driver cannot end early by itself, because the scheduler treats an unasked `cancelled` as a crash. When an edit or export comes and the running compile has already sent a preview, the scheduler should call `session.cancel()` and go on with the newer text. Previews already sent still count, so steady typing keeps showing pages. This needs no new type. We read this in the code and did not run Texyon with the scheduler.
2. **Warm-up:** add `focus?: SourceLocation` to `CompileRequest` and `View`, the place where the user will probably type next. The scheduler compiles the same text again when it changes and nothing else is running.
3. **`svg-pages` and `bitmap-pages`:** add `incomplete: boolean`, set if the engine knows that it left something out. Texyon does not say on which page. The viewer needs it to offer the PDF.
4. **`Session.cancel`:** the comment says "Stops what runs now". Add that an engine may finish its current step first, which can take seconds.

`FileChange`, `version`, `pageCount`, `complete`, `commands`, `drawPages` and the jumps fit as they are.

**`docs/ARCHITECTURE.md`:**

5. *Open risks, item 1:* replace it with this result, and add "Texyon does not draw virtual fonts" as a blocker for release.
6. *Open risks, "Texyon and bibliographies":* BibTeX runs in the browser. Biber and MakeIndex come from local or server builds at first.
7. *Where the compiler API is described:* Texyon's preview uses `bitmap-pages` and can leave out text. The viewer then offers the PDF.
8. *"An edit does not stop a running compile":* add "until its visible pages are shown".
9. *Choosing an engine:* the live preview prefers Texyon over an exact local engine. If the preview is `incomplete` and there is a local or server engine, offer that one.

**`docs/IMPLEMENTATION_PLAN.md`:** C8 also needs the warm-up, the worker of our own and BibTeX. Local or server builds matter earlier than planned for Biber users and for documents with virtual fonts.

## Limits, and what was not tested

- Headless browsers only. Painting SVG can be faster with a graphics card. Memory in Firefox was measured for WASM only.
- The two books are close to the p95 mark: one run of three went over 300 ms in each. The thesis is far from it in every run.
- The warm-up test waits for the warm-up to finish before it types. Real users will sometimes be faster.
- Some results come from a single run: the warm-up in the HoTT book, two device pixels, `LiveText`, SVG in the thesis and SVG in an `<img>`.
- Checkpoint memory cannot be set in the package, so we did not try other limits.
- Not tested: Safari, Electron, phones, sessions of hours, two documents at once, MakeIndex, Biber, `biblatex` with a real `.bbl`, glossaries, the full bundle offline, and the newest Texyon commit.
- The numbers belong to 0.4.0. Texyon changes fast, so pin the version and run `s2-prototype` again before an update.
