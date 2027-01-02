# Moving LaTeX in the browser from Texyon to realtime-tex

Written 25 December 2026. The app has used realtime-tex for LuaLaTeX since 26 December. [R11](spikes/R11-comparison.md) passed on the thesis and the FPGA book. The HoTT book missed the marks for p95 and memory, so the recommendation is to keep Texyon for now.

[realtime-tex](https://github.com/HenryXiaoYang/realtime-tex) (rtex) keeps LuaLaTeX running with the preamble loaded and typesets only the paragraph that changed. A full run in the background then corrects the pages. It has no WebAssembly support, so we would build our own version for the web.

**Texyon stays until the new engine beats it on the documents of [S2](spikes/S2-texyon.md).** If a trial fails, the migration stops.

Looked at: rtex 0.0.11, 9 December 2026.

## Why

| | Texyon 0.4.0 | rtex |
|---|---|---|
| Virtual fonts (`times`, `mathpazo`, `newtxmath`) | Live pages leave the text out, a release blocker | Handled |
| An edit | Median 26 to 43 ms, p95 up to 10 s without the warm-up ([S2](spikes/S2-texyon.md)) | 0.5 to 2 ms for a paragraph, natively, by its own figures |
| Live pages | Images | Glyphs with positions, so text can be selected |
| Licence | AGPL engine | Rust and Lua code MIT, LuaTeX GPL 3 or later |

## What gets worse

- **Only LuaLaTeX is exact.** XeLaTeX and pdfLaTeX projects become approximate. Texyon is built on XeTeX, so today XeLaTeX is the exact one. Documents with `xeCJK` need changes, or a real XeLaTeX.
- **Some edits wait for the background run:** table of contents, bibliography, `multicols`, `tcolorbox`, and paragraphs beside a `wrapfigure`. A changed preamble restarts the engine.
- **rtex is young.** It began in October 2026, has one main author, and says that its interfaces may change before 0.1. We pin a commit of [our own fork](https://github.com/ZTL-UwU/realtime-tex/tree/unitex), which carries our changes.
- **We host the TeX Live files.** They come from Texyon's site today.

Biber is a Perl program and stays unavailable in the browser, as now.

## Design

### Engine

LuaHBTeX from the TeX Live 2026 sources, compiled with Emscripten, in a worker. [BusyTeX](https://github.com/busytex/busytex) shows that this is possible. We make our own build because the current one with TeX Live 2026, [texlyre-busytex](https://github.com/TeXlyre/texlyre-busytex), is AGPL and contains engines that we do not need.

**Return to JavaScript while waiting.** Natively, rtex runs LuaTeX as a process that blocks until the next request. LuaTeX's `main_control` is a loop over global state, so a small patch can let it return when it waits and go on when called again. We then need neither shared memory, which requires cross-origin isolation, nor [JSPI](https://caniuse.com/wf-wasm-jspi), which not every browser has.

**Snapshots.** Nothing is on the WebAssembly stack at such a point, so the engine's memory, stack pointer and virtual files are its whole state. We can copy them and put them back, in about 20 ms. That gives:

- a restart in milliseconds after a crash, an endless loop or a leak
- one loaded preamble for the live engine and the background runs, instead of a second engine kept ready
- background runs that start at the last page before the edit, instead of page 1. A snapshot has 140 to 240 MB, so only a few fit into memory

### rtex core

The Rust core uses two threads, pipes, processes and files. About half of its 17,000 lines are in files that touch one of these. We put an interface for the engine and the files in front of them, and turn the session into one that reacts to events. It then runs in the engine's worker, without threads. Full runs get a second worker, so that typing does not wait for them.

### Pages

rtex sends lists of glyphs, rules and images per page. We draw them ourselves and lay selectable text on top. Pages that rtex cannot describe, such as some TikZ, are drawn from the PDF of the background run. rtex tells which source lines a paragraph comes from, which gives the jumps between source and page.

**Format.** The preview kind `drawn-pages` in `packages/compiler-api` passes rtex's own binary lists on as they are. They are compact (30 KB for a full page), the worker need not decode them, and one strict reader in the viewer checks them: `@unitex/compiler-api/display-list`. A page consists of parts:

| Page | `pdf` | `parts` |
|---|---|---|
| From a full run | `null` | Its list |
| With a paragraph typeset live | `null` | Its list with the old lines in `hidden`, and the paragraph's list with the place of each line in `rows` |
| That rtex cannot describe | Its page in the PDF | None |
| The same, with a live paragraph | Its page in the PDF, with the old lines as `covered` boxes | The paragraph's list with `rows` |

**What the driver sends:**

- **Fonts,** once, before or with the first page that needs them. `fontPreparer` makes them from TeX's files: it takes CFF and TrueType outlines as they are, also out of collections, and converts Type 1 with code from rtex's [VS Code extension](https://github.com/HenryXiaoYang/realtime-tex-vsc-plugin), which is MIT. It needs a function that reads files and the text of `pdftex.map`. A Type 1 font takes 5 to 15 ms.
- **Images,** once, with their bytes: PNG, JPEG and PDF. Live lists do not name their files. rtex says them in the message around the list.
- **Pages** that changed, with a new `version`. If `readDisplayList` refuses the list because it is too large, `isDrawable(list)` is false or a font cannot be prepared, the page comes from the PDF. If that is so for a live paragraph, wait for the full run.
- **The PDF** only if a page needs it. A new one replaces the old one, and pages that it changed come with it.
- **Links and destinations.** The lists have none. Until a patch adds them, take them from the PDF, or leave them empty.

**Jumps.** `Jumps` in `@unitex/compiler-api/display-list/driver` runs in the driver. It needs the lists, the files as the last run saw them, and rtex's `units`: the `uid` there is the unit in a page's lines, and the `span` is the `par_id` of an update. Within a unit it compares words, so a jump lands on the word and not only on the paragraph. Text without a unit, such as a footnote, belongs to the unit on its page that has its words.

**Drawing.** Glyphs are drawn one by one on a canvas, as text of a font whose characters are glyph numbers. So the browser does no layout, and its glyph cache makes it fast. Median per page of 1,600 glyphs, at 1.5 and 3 pixels per point:

| | Fonts on a canvas | Outlines on a canvas | SVG |
|---|---|---|---|
| Chromium | 5.5 and 7.5 ms | 9.2 and 13.4 ms | 34.5 and 42.4 ms |
| Firefox | 9 and 17 ms | 11 and 24 ms | 56 and 77 ms |
| WebKit | 6 and 8 ms | 16 and 23 ms | 47 and 56 ms |

**Checked** on 25 December 2026, with a production build and a headless browser without a graphics card:

- **Places.** The tests draw every recorded page at 400% (5.3 pixels per point) with this viewer and with PDF.js. Every pixel finds its colour within one pixel of the same place in the other drawing, in both directions. Half of the contrast around a pixel may be missing, because edges are blurred differently, and in a flat area 8 of 255 steps. So light fills count too. Every word is in both drawings, and its middle is at most 0.8 pixels away. This leaves out words that lie too close to others to be measured alone, a fifth of them, which only the pixels check. The same is true of the two edits, compared with the PDF of the next full run. All pass in Chromium, Firefox and WebKit. CI runs Chromium.
- **An edit,** from receiving the changed page to its being painted, without the engine: 12 ms in Chromium (p95 23 ms), 22 ms in Firefox (p95 35 ms), for a page with 2,500 glyphs. On a screen with twice the pixels, 24 ms in Chromium (p95 35 ms).
- **Memory** of the whole browser in Chromium, beyond its 310 MB with an empty viewer, after scrolling twice through all pages:

| Document | Highest | After a garbage collection | The same with the PDF |
|---|---|---|---|
| 97 pages of text | 230 MB | 50 MB | 400 and 100 MB |
| 177 pages, 62 images (47 MB), 22 pages from the PDF | 740 to 1,480 MB | 220 to 240 MB | 820 to 1,560, and 490 MB |

While scrolling that fast, no page of the first document was blank at any time, and 2 to 5% of the looks at the second one met a page that was not drawn yet. With the PDF it was 4 to 10%.

**What comes from the PDF:** PDF literals (TikZ, shadings), transparency and patterns, colours other than grey, RGB and CMYK, pictures with `clip`, text that does not run from left to right, bitmap and variable fonts, fonts with `embolden` and similar features, and lists beyond the limits in `read.ts`, which are at least five times what the largest of 2,455 recorded lists has.

**Known limits.**

- The lists do not tell TeX's hyphens at the end of a line from those of the author, as in *well-known*. So copied text keeps all of them, and the browser's search does not find a divided word.
- If the browser cannot show a picture, its place stays empty, and a notice says that something may be missing.
- A picture from a PDF is drawn with at most 16 million pixels. If that is not enough, only its visible part is drawn.

**Recordings.** `packages/preview/samples/drawn` has lists, fonts and PDFs of the sample projects, of a few documents made for this, and of two edits. `record.ts` there makes them with a native rtex and the Lua files of [our fork](https://github.com/ZTL-UwU/realtime-tex/tree/unitex), and shows in a few lines what a driver has to do. The tests draw them and compare them with the PDF.

### Driver

`packages/compiler-rtex`. Automatic selection prefers realtime-tex for LuaLaTeX. Without its TeX Live files on the server, Texyon previews LuaLaTeX projects approximately. Other projects can choose it for an approximate preview.

**Two long-lived workers** run the same script. One has the session: the core and the live engine. The other makes the full runs. They pass each other the files that changed.

**A compile** sends the pages with live paragraphs first, usually within one frame, and goes on until the full run agrees with the text. Pages in view come before the others. `cancel` ends the wait and leaves the engine as it is.

**The first pages** come before all that. As soon as the first full run begins the fourth page, or has written all pages of a shorter document, it sends up to three to an empty viewer, even if someone has typed since it began. It need not wait for the PDF, the auxiliary files or the core's layout. Until the run ends, their references and contents are as unfinished as in any first run. A document of up to three pages that ends without a PDF shows none.

**Opening** starts the full run and the live engine at the same time, each in its worker. The core would start the live engine first, and wait until it has read the preamble. So the driver tells it that there is no such engine, and lets one read the preamble in short steps meanwhile. The core asks again after the first layout, because it cannot place a paragraph before, and then gets that engine. If biblatex or BibTeX made a `.bbl` by then, it gets a new one, which reads that. An edit that comes between the last page and the layout waits up to a second for the layout, so that it is typeset live and not by another full run.

**Between full runs** the second worker reads the auxiliary files. BibTeX gets the citations, style and databases of each bibliography, including citations in chapters. It also reads the control database that biblatex writes with `backend=bibtex`. MakeIndex gets each `.idx`, including named indexes from imakeidx and the separate or tagged entries of splitidx. `.bib`, `.bst` and `.ist` files come from the folder of the main file, then from the project's top folder, the run's own files and TeX Live. The control database of biblatex always comes from the run. The next run reads the resulting `.bbl` and `.ind` files. The worker remembers each result and its diagnostics until the inputs change. An edit to a paragraph or a label alone does not run BibTeX.

- **An edit to a citation, an index entry or a bibliography command** asks for a full run, because the core typesets it live like any other text. This only sees the usual commands, those with `cite` or `index` in their name and `\bibliography`, `\bibliographystyle` and `\addbibresource`, and not macros of the document around them.
- **Several bibliographies.** The core makes another run if `<main>.bbl` or an `.ind` file beside it changed, but does not look at other `.bbl` files. So the driver writes their hashes to `<main>.rtex-others.ind`.
- **Commands in an included file** are for the whole document's bibliography. With chapterbib they are for the file's own. The log says which `.bbl` LaTeX wanted.
- **A `.bbl` of the project** is used if none of its databases can be found, if the document needs Biber, or if the document reads the file itself.
- **After a TeX error** both programs still run, as with latexmk, but not after a run that was stopped or that made no PDF.
- **After a change of packages** the `.aux` files of earlier runs can have commands that the new ones do not know, and the core stays with them. If a run reports a mistake in such a file, the driver opens the document in the core again, without them. It does so once, until a run has no such mistake.

Each program runs in a worker of its own. The page ends it five seconds after it was loaded, or on cancellation. Loading may take 20 seconds, and is tried again with the next build, but while someone types at most every 30 seconds. Each has 128 MiB of WebAssembly memory and can write 4 MiB. A pass allows 16 new jobs, 1,024 auxiliary files, 1,024 styles and databases, and 16 MiB of files and logs for them. If a document needs more jobs, the next pass goes on with the rest, and there are at most five. An auxiliary file visited twice in the same bibliography is read once.

**Errors** come from the logs, read by the same code as for latexmk, and while typing from the live engine. A missing `\input` file ends a run without a PDF, as with native LuaLaTeX.

**What holds a document.** Everyone who can edit a project writes programs that run here, because LuaTeX runs Lua.

- **Network and files:** the engine has no network and sees only the project, TeX Live and what it wrote itself. The policy of the workers lets them read only the app's assets and the TeX Live files. The hash of every file is checked before use.
- **Amounts:** `limits.ts` limits the memory of an engine, the files it writes, what it prints and sends, the snapshots, and what we read from its PDF. A write that does not fit ends the engine.
- **Time:** the engine asks its host now and then whether to go on. That ends most endless loops. For the rest, each worker gives a sign of life, and one that is silent for a quarter of the time that a build may take is replaced. If that was the live engine, the session is over and the app opens a new one. A run that only gets ready stops after 30 seconds until its pages are needed, and the live engine may read a preamble for about three times as long as the last one took, with at least a sixth of the time. When a document opens, it has two thirds of the time, and nothing waits for it. If it does not start, full runs show the edits. Time in which the computer slept does not count.
- **On disk:** files that do not fit into memory and snapshots go into a folder of the session in the browser's private file system. They take at most three quarters of the space that is left, so that projects can still be saved, and what does not fit stays in memory. The folder is deleted when the session closes, and when the app starts next if the browser ended first. Signing out closes the sessions.

**What does not work yet:**

- Biber, xindy, glossaries and nomenclatures need another engine. For imakeidx the driver reads the command recorded by the engine. It accepts MakeIndex with `-s` and the switches `-cglqrLT`. It does not interpret shell commands, quoted arguments, custom output paths or page-number options. Without a recorded command it uses MakeIndex defaults. That is also so with `\usepackage[splitindex]{imakeidx}`: the package never says the `options` of its indexes there, so a style is ignored without a message. Tagged splitidx names may contain letters, digits, underscores and hyphens (up to 64 characters). Others are left out, with a warning.
- A paragraph that grows covers what follows it until the full run is done. An image in a paragraph that is being edited appears then too.
- Every full run starts from the preamble, and a changed preamble starts the engine again.
- `export` makes a clean run with all its repetitions, so it takes as long as the first full build.
- The bundle has luaotfload's caches for [Latin Modern, TeX Gyre and Fandol](spikes/R5-texlive.md#font-caches). The first use of any other font in a session is slow.
- The desktop app does not have the engine. It has no source of TeX Live files for it, and its pages load from another kind of address.

**Measured** on 26 December 2026 with the documents of R2: a book about FPGAs, a thesis and the HoTT book. In each, 75 edits in three places, one every 120 ms. The computer was otherwise quiet and had all files of TeX Live at hand. The times end when the page has the new list. [Drawing it](#pages) comes on top.

| Document, browser | First pages | Settled | Edit, median / p95 / longest | Settled after edits | Memory, most / after |
| --- | --- | --- | --- | --- | --- |
| FPGA book, 263 pages, Chromium | 18 s | 44 s | 12 / 15 / 19 ms | 9 s | 1049 / 627 MB |
| The same, Firefox | 22 s | 52 s | 12 / 16 / 19 ms | 11 s | 966 / 858 MB |
| The same, WebKit | 17 s | 42 s | 12 / 15 / 16 ms | 9 s | 1538 / 1538 MB |
| Thesis, 177 pages, Chromium | 29 s | 78 s | 15 / 19 / 34 ms | 13 s | 1057 / 527 MB |
| The same, Firefox | 30 s | 79 s | 16 / 21 / 36 ms | 15 s | 934 / 788 MB |
| The same, WebKit | 29 s | 76 s | 16 / 35 / 40 ms | 15 s | 1254 / 1247 MB |
| HoTT book, 462 pages, Chromium | 27 s | 67 s | 14 / 19 / 53 ms | 13 s | 1086 / 713 MB |
| The same, Firefox | 33 s | 77 s | 15 / 21 / 60 ms | 15 s | 1085 / 1007 MB |
| The same, WebKit | 27 s | 64 s | 13 / 19 / 59 ms | 19 s | 1537 / 1415 MB |

- Every edit was shown live, before a full run. The memory is that of the tab's own process, without the viewer. The most is reached while a document opens, in WebKit also during later runs.
- **Safari frees more than this WebKit,** which is a test version for Linux. The prototype of R3b with the released engine reached 911 MB in Safari 27.2 on a Mac, with 555 edits in nine places of the FPGA book, a median of 9 ms and a p95 of 36 ms. The driver itself has not run there yet.
- A document of one page is there after about 2 s, and its PDF after 1 s more.
- **The times to open are from before two changes.** The first pages now come earlier, and BibTeX and MakeIndex run between the full runs.

**Opening since then,** measured on the same day in Chromium with version 0.0.11-unitex.2 of the engine, once for each document:

| Document | First pages | All pages | Settled | Memory, most |
| --- | --- | --- | --- | --- |
| FPGA book, 263 pages | 4 s | 32 s | 45 s | 919 MB |
| Thesis, 177 pages | 3 s | 52 s | 75 s | 1011 MB |
| HoTT book, 490 pages | 5 s | 49 s | 97 s | 1075 MB |

- The HoTT book now has its bibliography and index, which makes it 28 pages longer. It takes about 30 s more to settle, because LaTeX runs again with them.
- The test page no longer keeps its downloads, which had added about 70 MB to the memory in the first table.

**The 555 edits of S2** are harder than those of the first table: words, half-typed formulas, new paragraphs, headings and page breaks, and commands in the preamble, all over the text. Measured with the same engine in Chromium, before the two changes:

| Document | Shown within 300 ms | Median / p95 / longest |
| --- | --- | --- |
| FPGA book | 94% | 13 / 386 / 13,495 ms |
| Thesis | 91% | 13 / 613 / 32,878 ms |
| HoTT book | 79% | 13 / 17,921 / 30,670 ms |

- Slow edits are those that wait for a full run. That cannot be avoided after a change of the preamble, a heading or a page break. In the HoTT book, some paragraphs with much maths wait too.
- A half-typed command is not on the page until it is complete. Its error comes at once.
- A paragraph with a diagram drawn by PDF commands, such as one from Xy-pic, always waits, because the viewer takes such drawings from the PDF.

### Files

A bundle of our own with TeX Live 2026, the LuaLaTeX format made by our WebAssembly build, and the font index. The browser downloads only what a document needs. Servers pass it on as they do Texyon's now.

**Loading ahead.** The engine reads files synchronously, so on its own it asks for one object after another, and each one costs a round trip. An article with seven packages needs 65 of them, a homework with TikZ 96. So when a session opens, a short-lived worker loads those that the document will most likely need, five at a time, and the engine then finds them in the browser's cache.

- **Which ones** comes from `ahead.json` in the driver, which has the objects that every document needs, and those of some 370 common classes, packages, TikZ libraries, Beamer themes and headings. The page looks for these names in the main file and in the project's files that it loads. [ahead.mjs](../tooling/texlive/ahead.mjs) writes the table by running a small document for each name with the real engine. Run it again after a change of the bundle or the engine. A test fails if the table belongs to another bundle.
- **Nothing depends on it.** Anything else is loaded when the engine asks, as before. The worker stops at the first problem, after three seconds without a byte, and when the session closes. The hash of each object is still checked where it is used.
- **Five at a time,** because browsers open six connections to a server without HTTP/2, and the engine's own requests need one.
- **The engines wait for the first files,** those that every document needs, but at most 20 seconds. If a worker asks for an object that is still on its way, Chromium lets it wait for that. Firefox and WebKit load it a second time, which would cost several MB for the index and the format. A small file of a package can still be loaded twice.
- **A worker of its own,** because Chromium keeps in memory what a page has loaded, even after a garbage collection. When the worker ends, nothing is left.
- **A second visit** waits for nothing. The page notes in `localStorage`, under `unitex-texlive-start`, the bundle and when it has loaded the files that every document needs. That is good for 24 hours and says nothing about the project. The worker then begins when the session is open, and asks only for the files of the document's packages, which the browser mostly has.

Time from the page's start to the first pages, in Chromium with the development server, on 27 December 2026. Medians of three runs:

| Document | First visit, 60 ms for each request | First visit, no delay | Second visit | Files |
| --- | --- | --- | --- | --- |
| One line | 2.5 → 1.9 s | 2.0 → 2.0 s | 1.8 → 1.8 s | 12, 7.1 MB |
| Article with seven packages | 6.5 → 2.9 s | 2.9 → 2.7 s | 2.6 → 2.6 s | 67, 8.5 MB |
| Homework with TikZ | 8.8 → 3.6 s | 3.2 → 3.0 s | 2.9 → 3.0 s | 100, 9.2 MB |
| Beamer, theme Madrid | 8.2 → 3.3 s | 3.3 → 3.1 s | 3.0 → 3.0 s | 89, 8.5 MB |
| Packages that the table does not know | 5.8 → 5.1 s | 2.5 → 2.4 s | 2.3 → 2.3 s | 56, 7.8 MB |

### Licences

The engine gets a package and worker of its own, so its GPL code stays apart from ours. Whoever serves it must offer its source with our changes. The rules in `tooling/` for Texyon change to match. This is our reading, not a lawyer's.

## Trials

| ID | Question | Go on if | Result |
|---|---|---|---|
| R1 | Is LuaTeX fast and small enough in WebAssembly? | On the three documents of S2, pages match native LuaHBTeX, a run takes at most 2.5 times as long, and memory stays under 1 GB, in Chromium, Firefox and WebKit | [Pass](spikes/R1-luatex-wasm.md) |
| R2 | Do the return to JavaScript and the snapshots work? | Putting a snapshot back takes under 100 ms, and 1,000 continued runs give identical pages | [Pass](spikes/R2-snapshots.md) |
| R3 | Does the core work without threads? | It passes its own tests, and the 555 edits of S2 have a median under 50 ms | [Pass](spikes/R3-core-without-threads.md) |
| R3b | Does a tab need less than 1 GB, with full runs that start from snapshots? | The largest process stays under 1 GB on the three documents, and the edits stay as fast | [Almost](spikes/R3b-memory.md): not in WebKit, and the largest document is right at the limit |

They run one after the other, and each ends with a report in `docs/spikes/`. For scale: 100 pages take 1.4 to 6 s natively on our test machine, depending on the fonts, so R2's third use matters for long documents.

## Tasks

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| R4 | Reproducible engine build, published with its source | Opus | high | R1, R2 |
| R5 | TeX Live bundle and server route | Astra | medium | R1 |
| R6 | Compiler driver | Opus | high | R3, R4 |
| R7 | Pages, text selection, source jumps | Opus | high | R3 |
| R8 | BibTeX and MakeIndex | Neon | medium | R6 |
| R9 | Licence rules, package boundaries, hosting guide | Neon | medium | R4 |
| R10 | LuaLaTeX by default, notices for other engines | Opus | medium | R6 |
| R11 | Comparison with native LuaLaTeX and Texyon | Neon | high | R5 to R8 |
| R12 | Switch over and remove Texyon | Opus | high | R9 to R11 |

**R4.** *Done when:* CI builds the same engine from the pinned sources. Done: [tooling/rtex](../tooling/rtex/README.md) builds the engine, the core and their source archive in pinned containers, and the workflow *Engine* compares them with the checksums in the repository. The engine writes the three documents of S2 with the same bytes as the one of R1. R6 takes the package from the release that the workflow publishes.

**R5.** [Bundle and server route](spikes/R5-texlive.md). *Done when:* the sample projects build with only our server reachable.

**R6.** Live edits, background runs, errors, export and stopping, behind a setting while Texyon is the default. *Done when:* it passes the driver tests in `compiler-api`. [Done](#driver). Still to do: second runs that do not start from the beginning, and documents with `\begin{document}` in an included file.

**R7.** *Done when:* live pages match the PDF within one pixel on the sample projects, and text can be selected and searched.

**R8.** Both drivers use the MIT BibTeX port in [bibtex](../packages/bibtex). Its [build script](../packages/bibtex/build/build.sh) takes the source from Texyon's repository, and still does after R12: the port in there is MIT, unlike the engine, and the checked bytes come from this commit. [build.sh](../packages/compiler-rtex/makeindex/build.sh) builds MakeIndex 2.18 from TeX Live 2026 with WASI SDK 27 and checks the bytes. The two examples in [references.test.ts](../packages/compiler-rtex/test/references.test.ts) compare against native BibTeX 0.99e and MakeIndex 2.18 from TeX Live 2026.

**R9.** *Done when:* the licence check fails if the engine or its source offer is missing.

**R10.** New LaTeX projects ask for LuaLaTeX. Imports keep the engine named by the main file or latexmkrc when supported, then use the preamble to guess. Existing projects keep their setting. When realtime-tex previews a project written for another engine, a dismissible notice explains the difference. Editors can open the project settings from there. See [Choosing an engine](ARCHITECTURE.md#choosing-an-engine).

**R11.** *Done when:* S2's marks pass on all three documents: median under 100 ms, p95 under 300 ms, a tab under 1 GB, and no crash in 500 edits. [Failed](spikes/R11-comparison.md). All three had a median of 13 ms and no crash in 555 edits each. Even counting an error shown for a half-typed command, HoTT had a p95 of 362 ms and reached 1,183 MB.

**R12.** *Done when:* nothing refers to Texyon but the source of BibTeX (R8), and `bun run verify` passes.

The desktop app gets the same engine. Running native rtex with the installed TeX Live may come later.

## Open decisions

| Question | Suggestion |
|---|---|
| Who hosts the TeX Live bundle? | Whoever runs the server chooses: a folder, a bucket with the S3 interface or a web address. Ours is on Cloudflare R2, decided on 25 December 2026 |
| May we offer the core without threads to rtex's author? | Yes, after the trials. Nobody contacts them before that is decided |
