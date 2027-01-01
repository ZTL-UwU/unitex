# N3b. Live edits in the TeX driver

The driver in `packages/compiler-tex` can now stop on a changed page, keep
later pages and check them after a pause. It was built with
`@unitex/tex-engine` 0.2.0. The driver moved to 0.3.0 for
[N5](N5-drawings.md#the-driver) and 0.4.0 for [N3c](N3c-engine.md).
In the three-book replay, 1,455 of 1,665 updates stopped early.
Only 53 stops had time for the idle check. Their 9,322 pages matched.
We also sampled 72 stops for comparison with clean runs before idle and
checked all seven stops gained since the first replay.
The review covers the exact Lua used by these books. Other documents
can be refused. The app did not load this driver then.

## From the cursor to a settled document

1. The optional `prepare` request supplies the cursor path and line. With a
   settled build, the driver can replay to just before the paragraph. The
   checkpoint includes the console, file use, PDF position and the Lua
   decision. An update interrupts preparation. Without a cursor, the first
   differing line gives the runner a place to watch on the next pass.
2. [The run plan](../../packages/compiler-tex/src/plan.ts) chooses the last
   usable checkpoint before a changed input. The first pass saves every
   eighth page. Later passes save the first 24, every second page and the
   neighbours of the edit, subject to the store budget. The worker normally
   yields after 20 ms or a page. A single TeX command can take longer.
3. [Publication](../../packages/compiler-tex/src/publication.ts) gives the
   page in view priority over the background batch, even before the stop
   test. With a change earlier in the file the driver has to replay far
   enough to know what belongs in view. It can also use a retained checkpoint
   for a distant preview. A read of a stale value or file disqualifies that
   shortcut. The main run still resumes on the ordinary timeline.
4. [LiveEdits](../../packages/compiler-tex/src/live.ts) keeps the completed
   run separate from the prefix that actually ran. After an interruption
   it replays the records between the common checkpoint and the new start.
   Both sides must have consumed every changed region. The unread bytes
   and remaining lines of each open source, the ordered Lua digest, draft
   mode, boundary and streams must agree. The old and new page numbers
   can differ. [The index](../../packages/compiler-tex/src/live-stop.ts)
   checks live names, failed lookups, line dependencies, file probes and
   closing reads. It compares ordered writes between matching boundaries,
   so identical writes can fall on different pages.
5. At a stop the new prefix keeps its own links and destinations. Kept
   pages follow in physical order, with source lines shifted in the edited
   files. The old suffix includes its auxiliary events and retained
   checkpoint IDs. Only the real continuation can supply files to TeX,
   final diagnostics, or a PDF. The driver accepts recovered errors in
   nonstop mode if the engine's error counts agree with the messages that
   can be retained. Replacing a page removes its old errors. A truncated
   console that cannot account for every error prevents a stop. Kept
   warnings take their files from the complete console. Both
   the location and the line quoted in a warning follow inserted lines.
6. After 150 ms without cancellation, the same engine continues. It gives
   the next letter a second if more than 24 pages remain and the view
   needs no PDF. It waits once more after the last page. See
   [short documents](#typing-in-short-documents). Each page
   is compared with the kept list, links, destinations and writes. The
   ordinary publication path replaces any different page. Page count and
   closing writes are checked too. The internal statistics count differences,
   stops, pages checked, and uses of a distant checkpoint. BibTeX, MakeIndex
   and further passes still run until the inputs settle. Only then can the
   preview be complete and the session send `done`. Export runs from the
   start through PDF close.

The session interface already supports preparation, partial previews and
cancellation. It has no separate event for an early stop. Tests can observe
provisional diagnostics, then the final diagnostics. The scheduler still has
to send cancellation for a newer edit. The driver preserves changes that
arrive while it works.

## Lua

[The review](../../packages/compiler-tex/src/lua/README.md) and
[the pinned data](../../packages/compiler-tex/src/lua/review.json) are
separate from [the decision](../../packages/compiler-tex/src/lua/policy.ts).
The list has 76 file entries. A name alone never suffices.

| Code | Why it can run before a stop |
| --- | --- |
| Format, kernel, ltluatex, lualatexquotejobname, expl3, l3backend and lua-uni | Startup, callback registration, job names and fixed Unicode data. Check setup order and compare mutable kernel tables. |
| Driver and page writer | Read the current shipped nodes and fonts. Require the same draft mode. |
| luaotfload, fontloader, lualibs, fontspec and lualatex-math | Require the same font setup and engine font records. Check the generator site and parse serialized constant tables. Omit only the top-level cache time from the digest. Tail calls with a lost caller require an exact binary. |
| pdftexcmds | The quoted conversion forms return immediately to TeX. File queries remain in the digest. HoTT's two pinned back-reference queries use stat and open. The recorder saw the file on page 454 and at close. |
| PGF, pgfplots and prepcontour | Compare the sequence of plot setup and data points because construction retains Lua tables. |

A refusal records kind, name and the beginning of the chunk internally.
It rules out reuse until a restore before the refusal. The document still
runs. The engine separately blocks Lua PDF inclusion. User programs and
unknown generated data go to the end. At the time of this run that
included CJK documents. [N3c](N3c-cjk.md) adds comparisons of the package
tables and uses [engine 0.4.0](N3c-engine.md), which also records the
named link actions that blocked beamer below.

### Mutable Lua state

The original decision let an edit from 42 to 99 in an expl3 integer array
on page one keep 42 on page three. Both named and indexed PDF objects had
the same bug. Their registered commands ran without compiling another Lua
chunk. The [registered function review](../../packages/compiler-tex/src/lua/README.md)
lists their readers and writers, the other registered commands and callbacks.

The driver observes the writes when loading the pinned kernel at format
startup. It verifies both the original and instrumented bytes, then exposes
the original file to the document. [The observers](../../packages/compiler-tex/src/lua/states.lua)
compare named states for integer arrays and PDF objects. They publish a
digest at shipout and invalidate it immediately on any later write.
The engine checkpoints the Lua tables and the driver saves the digest.
All three regressions now replay through the changed value. Editing nearby
text without changing the tables still stops.

To measure small costs above the noise, one warm-up preceded two runs
without observers bracketing two with independent copies of the observers.
Each copy tracked the same writes and sent its own digests. The estimate
divides the mean extra time by the copy count. These were single recorded
draft passes in Node on the settled fixtures. No edit or checkpoint time
is included. Each book sent one digest per copy. The 100-page article
ran a regular expression and a `siunitx` quantity on every page, sending
100 digests and 99 invalidations per copy.

| Document | Without observers, ms | With observers, ms | Copies | Estimated cost per copy |
| --- | ---: | ---: | ---: | ---: |
| FPGA | 13,705 | 13,816 | 50 | 0.016% |
| HoTT | 17,500 | 17,546 | 50 | 0.005% |
| Thesis | 26,014 | 25,642 | 50 | Below measurement noise |
| Regex and siunitx | 1,116 | 1,212 | 25 | 0.34% |

### Common documents

[The Lua cases](../../packages/compiler-tex/test/prove-lua.ts) use the full
TeX Live bundle with `prove-driver.ts ENGINE TEXLIVE lua`. Each edits one
word on the first of three pages. The first two result columns describe N3b. [N3d](N3d-packages.md) revisits languages, fonts and shell probes. The last column gives the first barrier
to reuse. More code may need review after it. A stop measures provisional
reuse only, including for documents that still need another tool.

| Document | Before review fixes | After | What remains |
| --- | --- | --- | --- |
| fontspec with TeX Gyre Termes | Refused | Stop | |
| fontspec with Libertinus Serif | Refused | Stop | |
| fontspec with Fira Sans | Refused | Stop | |
| fontspec with Source Serif Pro | Refused | Stop | |
| unicode-math with `latinmodern-math.otf` | Refused | Refused | N3d admits the math script probe. |
| microtype | Refused | Refused | N3d reviews the module, queries and ligature settings. |
| babel with ngerman | Refused | Refused | N3d admits this setup. |
| babel with french | Refused | Refused | N3d compares French spacing and cached font parameters. |
| polyglossia with German | Refused | Refused | N3d compares the loaded language IDs. |
| biblatex with Biber, a database and citation | Stop | Stop | Biber is separate. |
| listings | Stop | Stop | |
| minted | Refused | Refused | The shell availability probe is outside the policy. Shell execution remains disabled. |
| cleveref | Stop | Stop | |
| siunitx | Stop | Stop | |
| beamer, default and Madrid | Refused | Refused | Navigation symbols emit PDF named actions. Both stop since engine 0.4.0, see [N3c-engine.md](N3c-engine.md). |
| tcolorbox | Stop | Stop | |
| luacode | Refused | Refused | Loading the package alone passed in N3d. Arbitrary user Lua remains refused. |

Beamer's `GoToPage`, `GoBack` and `Find` actions appear in
`page.unsupported`. The recorded page risk mask here was 3, with no Lua
refusal. Disabling navigation symbols allowed a stop. The font probes
also stopped with `\addfontfeature` and with Fira Sans first loaded on
page three after TeX Gyre Termes. Changing the letter spacing and replacing
that late font with Source Serif Pro both matched clean runs. For Latin
Modern Math, selecting by family name used an existing reviewed query
and stopped. That does not cover the package generally.

### Long documents without a stop

The old candidate search walked the remaining pages for each miss. The
new index groups positions by open files and remaining line counts, Lua
state, boundary and stream positions. It checks the actual unread bytes
using the common suffix of each immutable pair of versions. Last reads
and line-dependent writes are indexed once. A backward pass computes the
live line levels at each boundary when a shift first needs them.

In a 1,000-page article, adding a comment line on page one shifted all
later lines. The last page checked for the edited source file. Both runs
rejected 998 otherwise matching boundaries. Time in the driver's page
comparison fell from 16.00 to 0.084 ms per page, including the one-time
index work at the first match. The entire edit took 18.71 s before and
2.19 s after. With a line-dependent write on the last page instead, the
old backward scan already rejected immediately. Comparison took 0.139
and 0.045 ms per page respectively, and the edit took 2.17 and 2.09 s.
These are single Node runs on the same machine.

## Checks

The book replay used the [N3a projects](N3a-driver.md) and all 555 edits of
each [recorded sequence](N1-engine-build.md#checking-early-stops), in order.
It asked for the page of the edited text. The next edit interrupted work at
a stop, 300 ms after the first preview or after six seconds, whichever came
first. The first stop and final edit at each of nine locations could finish
to give the idle check work and leave a current reference for the next
location. No compilation result was used to select the locations.
Typing and deletion accounted for 1,053 of the 1,665 updates.

Before the review fixes the three books stopped 450, 496 and 502 times
respectively, for 1,448 stops. The repeat lost no stops. Seven more
formula edits in the thesis reached a valid boundary before cancellation.
At location six, five runs reached page 93 after restoring page 89.
The previous runs were cancelled before consuming all the edits. At
location nine, two runs reached page 32 from page 25. Previously the last
comparison still saw a live key. These counts depend on the cancellation
deadline and machine load.

| Action | FPGA | HoTT | Thesis |
| --- | ---: | ---: | ---: |
| Type | 222/243 | 243/243 | 239/243 |
| Delete | 97/108 | 108/108 | 106/108 |
| Add a paragraph | 3/27 | 0/27 | 11/27 |
| Remove a paragraph | 23/27 | 24/27 | 25/27 |
| Edit a formula | 98/126 | 113/126 | 120/126 |
| Add a page break | 0/9 | 0/9 | 0/9 |
| Remove a page break | 5/9 | 5/9 | 5/9 |
| Change the preamble | 2/6 | 3/6 | 3/6 |
| **Stops** | **450/555** | **496/555** | **509/555** |
| Pages from restore to stop, median / p95 | 2 / 3 | 1 / 3 | 1 / 4 |
| Stops checked on idle | 17 | 18 | 18 |
| Pages checked on idle | 2,384 | 5,170 | 1,768 |

For the [N1b sample](N1-engine-build.md#original-sample) within those
sequences, 144 of 144 typed letters and deletions stopped again. There were
16 stops in 36 paragraph edits (4 FPGA, 4 HoTT, 8 thesis). N1b had 28 fast
stops. It scored the distance from the last changed page on complete pairs
of runs with settled inputs, including a review of closing code specific
to the books. Here typing can interrupt replay well before that page, and
the reference is the last complete pass. Five of the 20 paragraph misses
returned exactly to its inputs. Eight still had different open inputs, one
had a different boundary, three had a live PDF layout, two had writes that
depended on line numbers and one had a changed file read back. HoTT has 490
pages in the driver's project and 462 in the pre-settled engine fixture.

For every stop the harness saved the page lists, links and destinations
as digests before the idle pass, together with the actual starting
auxiliary bytes. It chose 24 stops spaced evenly through each book's
successful stops, including the first and last. A fresh engine with the
original TeX Live kernel, no recording and no checkpoints ran from line
one in the same mode, with the same job clock and those starting files.
All 6,312 FPGA, 11,760 HoTT and 4,248 thesis pages matched, including
links and destinations. The seven additional thesis comparisons covered
another 1,239 pages, all equal.
No reference exceptions were needed for that comparison. It tests equality in that
pass. A reference can still change on a later pass.

### What prevented an early stop

These are the last reasons at cancellation or the end of a pass. A later
page could still qualify after a miss.

| Reason | FPGA | HoTT | Thesis |
| --- | ---: | ---: | ---: |
| Input stack or remaining source differs | 59 | 15 | 8 |
| Boundary differs | 14 | 1 | 9 |
| Changed region still ahead | 17 | 3 | 3 |
| Same inputs again | 7 | 7 | 6 |
| Changed binary or set of inputs | 1 | 0 | 0 |
| Live PDF object layout | 4 | 10 | 14 |
| Another live key | 0 | 3 | 5 |
| Readback | 3 | 10 | 1 |
| Write depends on a line number | 0 | 9 | 0 |
| Different Lua sequence | 0 | 1 | 0 |

An earlier trial cancelled even while jumping between locations, with no
pause to settle the intervening edits. Each location leaves 15 characters
in the document. An edit near the beginning cannot use the old suffix
until the run reaches all the later changes too. That trial saw just 16
stops in FPGA. Two other problems showed up. HoTT's back-reference queries
were missing from the Lua review, and replaying a prefix marked every
auxiliary write as changed before matching the old pages. The latter blocked
the thesis at a read on close even with identical writes. The comparison
now covers the full interval. A refusal seen on an earlier pass no longer
appears as the reason on a later pass.

Key `0x80040008` describes PDF object-number layout. A change matters when
the suffix reads a binding or a number before overwriting it. A matching
page boundary alone is insufficient. The driver keeps this test and checks
closing dependencies even when the book experiment could repair specific
list entries or bookmark source lines.

### Other checks

- Thirteen small documents and opening the three books matched clean runs
  in `prove-driver.ts`, including exported PDF bytes. The separate text
  extraction heuristic still flags hidden beamer text and one missing CJK
  glyph, as in [N3a](N3a-driver.md).
- `prove-driver.ts edit` grouped the same edits into 100 updates per book.
  The page, link, destination, preview PDF and error comparisons passed at
  updates 50 and 100. This includes matching document errors during an
  unfinished command. There were 91, 94 and 94 cancellations respectively
  in FPGA, HoTT and the thesis. Another 1,569, 2,839 and 1,008 pages passed
  idle checking.
- A generated run exercised ten families of small documents over 100 edits
  each. It varied counters, definitions, floats and footnotes, marks, included
  files, links and labels, writes, paragraph and page counts, errors, and
  reviewed and unreviewed Lua. It reused clean results for identical inputs.
  There were 500 stops in 1,000 edits, 2,007 pages checked and no differences
  in provisional pages, final pages or errors. A separate fixed case uses
  primitive shipout to allow a physical page to come and go without changing
  LaTeX's absolute shipout counter. It checks links, destinations and a source
  jump both ways before settlement.
- [The phase tests](../../packages/compiler-tex/test/interrupt.test.ts)
  use a test worker to report where the real compile is. They try an export
  while busy, then an edit, cancel or close during the visible page, further
  pages, the pause, the check, BibTeX and another TeX pass. All 18 passed.
  [The live edit tests](../../packages/compiler-tex/test/live-edits.test.ts)
  include a page-five error across edits on pages 20, 2 and 5, an unfinished
  command, a repair, distant edits, a stale macro, duplicate errors and
  warnings in an input file. The Node session tests also add, rename and
  delete project files after a stop and after an interrupted compile.
- Firefox and WebKit each passed 16 contract tests and opened the FPGA
  book for eight edits. Firefox stopped early six times. WebKit showed
  updates but had no stop before cancellation in that short run.

## Chromium

These browser measurements predate the review fixes. One cold visit per
configuration, with the driver in its worker and files
on the same origin, without the editor and viewer. Times include opening
the session. N3a and compiler-rtex are the first-visit results from
[the baseline](N3a-driver.md). The control used this driver's code with
recording and the Lua decision switched off before startup.

| Document | First page / settled, s | Control, s | N3a, s | compiler-rtex, s |
| --- | ---: | ---: | ---: | ---: |
| Article | 2.00 / 4.88 | 1.77 / 4.48 | 1.7 / 4.4 | 1.9 / 3.0 |
| FPGA | 2.73 / 52.29 | 2.13 / 46.89 | 2.1 / 44.7 | 2.6 / 43.3 |
| HoTT | 2.66 / 111.84 | 2.58 / 102.28 | 2.6 / 110.9 | 3.7 / 104.0 |
| Thesis | 2.66 / 137.87 | 2.28 / 118.27 | 2.4 / 118.0 | 2.5 / 75.9 |

The first-page target was missed. The initial run can be the only pass
and can be interrupted by an edit. Version 0.2.0 selects recording before
startup. Changing modes requires a fresh engine and loses the preamble
checkpoint. An experiment starting unrecorded, then creating a fresh
recording engine for the second pass, brought FPGA to 2.15 / 48.78 s.
The article reached its first page in 1.79 s but took 5.60 s to settle.
It also leaves a single-pass document without a reference for the first
edit. The driver therefore records from startup. A cheaper way to start
recording at a checkpoint remains open.

### Typing

The clock starts at `update`. The first response can contain no replacement
page. The repaint columns count only previews carrying the target page,
including the PDF if needed. An unchanged list needs no repaint. If a
picture page is pending, cancellation can come before its PDF. For books
these are the typing and deletion edits in the first 100 recorded changes.
The article received 100 characters at paragraph four. The benchmark
interrupted each compile after a stop and preview or 350 ms after the
first preview. It allowed the fourth edit in the thesis to finish.

| Document | First response, median / p95 ms | Repainted | Repaint, median / p95 ms | Stops in 100 updates |
| --- | ---: | ---: | ---: | ---: |
| Article | 295 / 335 | 100/100 | 295 / 335 | 99 |
| FPGA | 96 / 114 | 34/65 | 81 / 105 | 16 |
| HoTT | 88 / 121 | 56/65 | 87 / 114 | 57 |
| Thesis | 119 / 246 | 1/65 | 16,977 for the one PDF | 59 |

The article missed both typing targets, 100 ms median and 300 ms p95.
A separate instrumented run of ten edits took 244 ms median. Typical
contributions were 10 ms to restore, about 230 ms in the engine step
(including 21 ms saving four checkpoints) and about 1 ms elsewhere
before sending. Most time went to completing the page after the cursor.

Both thesis locations and the second FPGA location required the PDF.
On thesis page 76 the first response took 116 ms, the stop 128 ms and
the exact page 16,977 ms. For a separate text measurement in each book,
the benchmark took the first long prose line with a jump to a directly
drawn page in the selected chapter. Forty characters and ten deletions
all repainted. FPGA page 105 took 36 / 41 ms and thesis page 15 took
56 / 68 ms. Those two visits also included a paragraph insertion, its
removal and a new section. Each stopped early on 52 of 53 changes.

| Document | Insert paragraph, ms | Add section, ms | Find page / prepare cursor, ms |
| --- | ---: | ---: | ---: |
| Article | 254 | 301 | 15 / 27 |
| FPGA text | 36 | 35 | 14 / 183 |
| HoTT | 64 | 85 | 19 / 836 |
| Thesis text | 52 | 56 | 1 / 68 |

These are repaints, including the median of three paragraph insertions
in HoTT. The article paragraph used another visit. The section was an
additional edit after the 100 updates for the article and HoTT. The
navigation columns show the first source lookup and preparation separately.
Moving far enough to need replay can make preparation slower than typing.

### Typing in short documents

A short document has no page to stop at, so each letter sets it from the
paragraph of the cursor to the end. In the one page of a new project that
took half a second. Five things were behind it, and none needed the engine.

- **luaotfload made its font caches again.** The bundle has them for some sizes of
  Latin Modern, but luaotfload compares the date of the font in them with that of
  the file. The driver gave each file the time of the session. All files of
  TeX Live now have the date for which the bundle was made. Other fonts without a cache can still be parsed again
  for each letter if first used after the cursor.
- **The list of Type 1 fonts was read again.** It has 5 MB, and LuaTeX reads
  it at the first page with mathematics. It now reads it before the text, so
  the checkpoint there has it. This differs from LuaTeX outside of unitex for
  `\pdfextension mapfile` and `\pdfextension mapline` without a sign, if they
  come in the text, in `\AtBeginDocument` or in `begindocument/end`. There
  they replace the whole list, and here they only add to it. An entry that the
  list has already wins: "entry for 'cmr10' already exists, duplicates
  ignored". Used directly in the preamble, they replace the list as before.
  `+` and `=` in the text also work as before.
- **Checkpoints went to the file and back.** A letter used it more than a
  thousand times. That takes 2 ms in a normal window and over 100 ms in a
  private one, such as those of our tests. The first fix kept the most recent
  64 MB in memory there. [Books](#typing-in-books) led us to keep the rest
  there too. A normal window keeps using the file: copies in memory made a
  letter in a document of 55 pages take 8 ms more.
- **The end of the document cannot be stopped.** After the last page, LuaTeX
  writes its auxiliary files and embeds the fonts, even in a draft. A letter
  that came then had to wait. The driver waits 300 ms for it before that,
  unless a page in view can only be shown from the PDF.
- **The way back to the cursor** waited for the next letter. The driver now
  goes back as soon as it is done.

Unpacked files of TeX Live now have 64 MB instead of 24, and large fonts are
among them. At the time this added up to 40 MB in a normal window and 104 MB
in a private one.

Time from the key to the letter on the page, in the built app with headless
Chromium, median / maximum in ms. Ten letters with 900 ms between them, or
twenty with 130 ms.

| Place, time between letters | Normal window, before | After | Private window, before | After |
| --- | ---: | ---: | ---: | ---: |
| First paragraph, 900 ms | 297 / 297 | 61 / 78 | 657 / 724 | 67 / 85 |
| First paragraph, 130 ms | 337 / 472 | 80 / 90 | 1,158 / 1,496 | 79 / 88 |
| List item, 900 ms | 300 / 400 | 45 / 47 | 568 / 636 | 53 / 55 |
| List item, 130 ms | 397 / 527 | 64 / 73 | 727 / 1,097 | 64 / 71 |

With other work on the computer, one run in a private window took 147 / 238 in
the first row. If a page takes longer than the time between two letters, the
next one cancels it, and the page falls behind until there is a pause.

After the last page, about 125 ms remain in which nothing can stop LuaTeX. Some
80 ms of them embed fonts in a PDF that a draft never shows. Only a change of
the engine can leave that out.

### Typing in books

The first letter in the preface of the 263-page FPGA book reached the worker
in 8 ms. Cutting the old timeline took 33 ms. On line 13, LuaTeX spent
about 70 ms reading Latin Modern Roman at 8 points and making its cache.
The preview left at 173 ms and the canvas changed at 197 ms. The bundle
has caches for 9, 10 and 12 points. Before the project runs, the driver
now asks the font loader for the 8-point data too. This costs one load
even if the book never uses that size. It defines no new TeX font.

After a stop, the worker used to spend most of the time between letters
checking later pages. In a private window, returning to the chapter took
1,739 reads and 238 writes before the preview, 308 ms in file calls alone.
The next letter needed 13 reads and 2 ms. The worker now waits up to a
second before checking a long suffix. An edit still wakes it immediately.
Where the browser keeps the file in memory, the worker leaves it empty and uses
its 256 MiB allowance directly. Together with the usual 224 MiB this gives
480 MiB for checkpoints, with no separate 64 MiB cache.

Time from the key to the next change of a visible canvas in the built app,
in ms. Each cell gives the upper median and maximum over three runs in
headless Chromium, with the same gaps and counts as for the short document.
At 130 ms a change can cover several letters.

| Place, gap | Normal before | After | Private before | After |
| --- | ---: | ---: | ---: | ---: |
| Preface, 900 ms | 203 / 224 | 112 / 137 | 355 / 542 | 98 / 117 |
| Preface, 130 ms | 120 / 256 | 49 / 173 | 133 / 1,151 | 71 / 150 |
| Chapter, 900 ms | 122 / 170 | 88 / 188 | 113 / 621 | 82 / 147 |
| Chapter, 130 ms | 91 / 143 | 92 / 177 | 94 / 739 | 88 / 171 |

The private window met 120 / 250 in every run. The normal window still
missed 90 / 150. In one repeated preface edit the worker got the compile
at 20 ms, sent the page at 83 ms and the canvas changed at 105 ms.
Moving between chapters can still require a distant checkpoint.

Opening the book took 52–54 s before and 51–53 s after in a normal window,
60–63 s and 55–58 s in a private one. The peak across Chromium processes
fell from 1,875 to 1,840 MiB and from 2,693 to 2,424 MiB respectively.
The private app still exceeded 2 GiB. The four new-project medians in
the order above for short documents were 60, 64, 44 and 64 ms before,
and 60, 64, 45 and 64 ms after.

With the in-memory store, 449 FPGA edits, 494 HoTT edits and 482 thesis
edits stopped out of 555 each. The idle checks found no differences on
9,321 pages. As in [the book replay](#checks), a fresh engine started
from the same auxiliary files at 24 sampled stops per book. The page
lists, links and destinations matched on all 22,320 pages.

### Memory

Earlier measurements of all of Chromium's processes together, from opening the document
through its 100 updates. A normal window can keep checkpoints on disk, and a
private one had less room there.

| Document | Normal window, MiB | Private window, MiB | Private, first response, median / p95 ms |
| --- | ---: | ---: | ---: |
| Article | 762 | 1,050 | 593 / 640 |
| FPGA | 1,336 | 1,850 | 261 / 1,608 |
| HoTT | 1,506 | 1,826 | 229 / 1,094 |
| Thesis | 1,527 | 1,901 | 159 / 1,724 |

Those runs stayed below 2 GB. The private windows of the three books ran after a last
fix that releases old checkpoints also after a cancelled update. The others ran
before it.

For the book change we also called the built driver directly in Chromium,
through the first 100 edits of each sequence. These peaks include the test
page, the project and all browser processes (PSS plus swap PSS, sampled
every 400 ms). They exceed the 2 GiB goal in private windows even on the
old driver. Times are to the first preview in a private window, excluding
edits cancelled before any preview. Each cell is from one run.

| Book | Normal MiB, after | Private MiB, before / after | Private median / p95 ms, before | After |
| --- | ---: | ---: | ---: | ---: |
| FPGA | 1,526 | 2,107 / 2,000 | 115 / 904 | 95 / 255 |
| HoTT | 1,588 | 2,090 / 2,121 | 77 / 448 | 82 / 136 |
| Thesis | 1,849 | 2,213 / 2,158 | 440 / 681 | 155 / 274 |

## What remains

- **N4** can shorten the wait for changed references. A new section or
  label can still show an old number until the auxiliary passes finish.
- **N5** is done. Pages with images and drawings no longer wait for a PDF.
  [Its report](N5-drawings.md#the-driver) has the new measurements.
- **N6** needs the format and worker policy described in N3a, the isolated
  loader, build switch and notices. Pass the viewport and cursor through
  the existing interface and keep cancellation active during idle work.
