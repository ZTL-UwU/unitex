# Moving LaTeX in the browser from Texyon to realtime-tex

Written 25 December 2026. Status: the trials [R1](spikes/R1-luatex-wasm.md), [R2](spikes/R2-snapshots.md) and [R3](spikes/R3-core-without-threads.md) passed. Typing is fast enough. [R3b](spikes/R3b-memory.md) brought memory to about 1 GB or less in Chromium and Firefox, but not in WebKit. That, and the edits that wait for a full run, are what R6 has to solve first.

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

rtex sends lists of glyphs, rules and images per page. We draw them ourselves and lay selectable text on top. Its [VS Code extension](https://github.com/HenryXiaoYang/realtime-tex-vsc-plugin) is MIT and already reads OpenType and Type 1 outlines in TypeScript. Pages that rtex cannot describe, such as some TikZ, are drawn from the PDF of the background run. rtex tells which source lines a paragraph comes from, which gives the jumps between source and page.

### Files

A bundle of our own with TeX Live 2026, the LuaLaTeX format made by our WebAssembly build, and the font index. The browser downloads only what a document needs. Servers pass it on as they do Texyon's now.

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

**R6.** Live edits, background runs, errors, export and stopping, behind a setting while Texyon is the default. It starts from the prototype of [R3b](spikes/R3b-memory.md), which has the files outside of memory and the snapshots for full runs. Safari's memory comes first: R3b measured up to 2.1 GB in WebKit, and R11 allows 1 GB. Then faster opening, second runs that do not start from the beginning, and documents with `\begin{document}` in an included file. *Done when:* it passes the driver tests in `compiler-api`.

**R7.** *Done when:* live pages match the PDF within one pixel on the sample projects, and text can be selected and searched.

**R8.** We already have BibTeX as WebAssembly. MakeIndex is compiled the same way.

**R9.** *Done when:* the licence check fails if the engine or its source offer is missing.

**R10.** Existing projects keep their setting.

**R11.** *Done when:* S2's marks pass on all three documents: median under 100 ms, p95 under 300 ms, a tab under 1 GB, and no crash in 500 edits.

**R12.** *Done when:* nothing refers to Texyon, and `bun run verify` passes.

The desktop app gets the same engine. Running native rtex with the installed TeX Live may come later.

## Open decisions

| Question | Suggestion |
|---|---|
| May new projects ask for LuaLaTeX? | Yes, because it is the engine that the browser would match |
| Who hosts the TeX Live bundle? | Whoever runs the server chooses: a folder, a bucket with the S3 interface or a web address. Ours is on Cloudflare R2, decided on 25 December 2026 |
| May we offer the core without threads to rtex's author? | Yes, after the trials. Nobody contacts them before that is decided |
