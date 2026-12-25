# R1: LuaTeX as WebAssembly

**Pass.** LuaHBTeX runs in all three browsers in 1.1 to 1.8 times the time of our native build, and its PDFs are the same.

| Mark, on the three documents of [S2](S2-texyon.md) | Result | |
|---|---|---|
| Pages match native LuaHBTeX | All 930 pages, in Chromium, Firefox and WebKit | Pass |
| A run takes at most 2.5 times as long | 1.1 to 1.8 times, except [one run on a busy machine](#speed) | Pass |
| Memory under 1 GB | 410 to 670 MB for the largest process | Pass |

- **A full run is slower than Texyon's first build** for two of the three: 11 to 17 s against 7 to 8 s. So the migration depends on [snapshots](R2-snapshots.md) and live paragraphs, not on full runs.
- **Firefox warns** that it will drop the form of exceptions that this build uses. R4 has to compile with the new one.

## What was tested

25 December 2026. LuaHBTeX 1.24.0 from the signed TeX Live 2026 sources, compiled with Emscripten 7.0.5 and `-O3`. Same machine as S2: AMD Ryzen 9 8945HS, 30 GB of memory, other programs running. Chromium 161, Firefox 162, and WebKit 27.2 in Playwright's container.

The documents are S2's, for LuaLaTeX. The FPGA and HoTT books got one more line at the top, because they use commands of pdfTeX that LuaTeX lacks. Our native build has the same sources and `-O2`. The LuaLaTeX of Arch Linux takes about as long.

Each run is one pass with the `.aux` and `.bbl` files in place, in a fresh engine in a worker. Times leave out downloads.

## Speed

Seconds for one run, at a load of 1 to 4. WebKit's thesis runs are the exception, with a load of 12.

| | Pages | Native | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|---|---|
| FPGA book | 263 | 8.1 to 9.2 | 12.0 to 12.6 | 11.0 to 12.0 | 12.5 to 12.9 | 13.3 |
| HoTT book | 490 | 11.1 to 13.2 | 15.8 to 16.2 | 14.3 to 15.1 | 15.6 to 16.4 | 17.1 |
| Thesis | 177 | 17.9 to 20.6 | 24.3 to 26.3 | 25.0 to 25.2 | 22.0 to 23.8 | 27.0 to 34.3 |

WebKit's second runs of the two books took 23.2 and 21.2 s at a load of 14. For the FPGA book, that is 2.7 times our native time, which we measured on a quieter machine.

An engine is ready in 20 to 100 ms once its files are there. Making the LaTeX format takes 1.3 s.

## Same pages

We compared every object of the PDFs. Only the file identifier differs, which TeX makes from the folder and the time. All browsers and Node give the same bytes.

One trap: a run without its font files still ends with the right number of pages. Compare the PDFs, not the page counts.

## Memory

| Largest process, MB | Chromium | Firefox | WebKit |
|---|---|---|---|
| FPGA book | 413 to 426 | 470 to 477 | 633 to 669 |
| HoTT book | 443 to 449 | 478 to 481 | 571 to 594 |
| Thesis | 446 to 451 | 530 to 531 | 588 to 643 |

The engine's own memory grows to 221 or 266 MB. The rest is its files and the PDF. This is without the editor and the preview.

## Downloads

| | Compressed |
|---|---|
| Engine | 1.7 MB (6.4 MB unpacked) |
| Files for one document | About 9 MB, and its pictures |

Texyon needs 17.1 MB for the engine, 10.6 MB for the starter pack and about 9 MB per document.

Of the 9 MB, 2.8 are the format, 2.0 fonts, 1.2 to 1.5 packages, 1.1 the font index and 0.7 a cache of parsed fonts. That cache only fits one kind of machine, so our own build has to make it.

## For R4 and R5

- Compile with `-sWASM_LEGACY_EXCEPTIONS=0` and measure again.
- Of the TeX Live sources, only the target `luahbtex` in `texk/web2c` and its libraries are needed. ICU is not. zlib and zziplib each need one define.
- CTAN's mirrors carry a repacked source archive with another checksum. Take the signed one and check the signature.
- The font cache goes to `/var/lib/texmf/luatex-cache`. Without it, each new engine parses all fonts again.

## Not tested

Phones, Windows and macOS, documents with system fonts, `biber`, shell escape, and Safari itself. Playwright's WebKit is close to it, but not the same.

The code and the output are on the branch `r1-prototype`, in `prototypes/r1-luatex`.
