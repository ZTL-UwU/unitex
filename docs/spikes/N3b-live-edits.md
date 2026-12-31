# N3b. Live edits in the TeX driver

The driver in `packages/compiler-tex` can now stop on a changed page, keep
later pages and check them after a pause. It uses `@unitex/tex-engine` 0.2.0.
Across three books the driver stopped early on 1,448 of 1,665 updates.
The idle check found no differences in 9,322 pages. The app does not load
it yet.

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
   console that cannot account for every error prevents a stop.
6. After 150 ms without cancellation, the same engine continues. Each page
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
The list has 75 file entries. A name alone never suffices.

| Code | Why it can run before a stop |
| --- | --- |
| Format, kernel, ltluatex, lualatexquotejobname, expl3, l3backend and lua-uni | Startup, callback registration, job names and fixed Unicode data. Check the expanded calls and compare setup order. |
| Driver and page writer | Read the current shipped nodes and fonts. Require the same draft mode. |
| luaotfload, fontloader, lualibs, fontspec and lualatex-math | Require the same font setup and engine font records. Check the generator site and serialized data, including 34 font tables with a decimal clock field. Tail calls with a lost caller require an exact binary. |
| pdftexcmds | The quoted conversion forms return immediately to TeX. File queries remain in the digest. HoTT's two pinned back-reference queries use stat and open. The recorder saw the file on page 454 and at close. |
| PGF, pgfplots and prepcontour | Compare the sequence of plot setup and data points because construction retains Lua tables. |

A refusal records kind, name and the beginning of the chunk internally.
It rules out reuse until a restore before the refusal. The document still
runs. The engine separately blocks Lua PDF inclusion. User programs and
unknown generated data go to the end, as do CJK documents. For ctex and
luatexja a future review needs to compare the Lua parameter tables at
the boundary. A digest of loads alone cannot establish that.

## Checks

The book replay used the [N3a projects](N3a-driver.md) and all 555 edits of
each [recorded sequence](N1-engine-build.md#checking-early-stops), in order.
It asked for the page of the edited text. The next edit interrupted work at
a stop, 300 ms after the first preview or after six seconds, whichever came
first. The first stop and final edit at each of nine locations could finish
to give the idle check work and leave a current reference for the next
location. No compilation result was used to select the locations.

| Action | FPGA | HoTT | Thesis |
| --- | ---: | ---: | ---: |
| Type | 222/243 | 243/243 | 239/243 |
| Delete | 97/108 | 108/108 | 106/108 |
| Add a paragraph | 3/27 | 0/27 | 11/27 |
| Remove a paragraph | 23/27 | 24/27 | 25/27 |
| Edit a formula | 98/126 | 113/126 | 113/126 |
| Add a page break | 0/9 | 0/9 | 0/9 |
| Remove a page break | 5/9 | 5/9 | 5/9 |
| Change the preamble | 2/6 | 3/6 | 3/6 |
| **Stops** | **450/555** | **496/555** | **502/555** |
| Pages from restore to stop, median / p95 | 2 / 3 | 1 / 3 | 1 / 4 |
| Pages checked on idle | 2,384 | 5,170 | 1,768 |

For the [N1b sample](N1-engine-build.md#original-sample) within those
sequences, 144 of 144 typed letters and deletions stopped again. There were
16 stops in 36 paragraph edits (4 FPGA, 4 HoTT, 8 thesis). N1b had 28 fast
stops. It scored the distance from the last changed page on complete pairs
of runs with settled inputs, including a review of closing code specific
to the books. Here typing can interrupt replay well before that page, and
the reference is the last complete pass. Five of the 20 paragraph misses
returned exactly to its inputs. Seven still had different open inputs, two
had different boundaries, three had a live PDF layout, two had writes that
depended on line numbers and one had a changed file read back. HoTT has 490
pages in the driver's project and 462 in the pre-settled engine fixture.

For every stop the harness saved the page lists, links and destinations
as digests before the idle pass, together with the actual starting
auxiliary bytes. It chose 24 stops spaced evenly through each book's
successful stops, including the first and last. A fresh engine without
recording or checkpoints ran from line one in the same mode, with the
same job clock and those starting files. All 6,312 FPGA, 11,760 HoTT and
4,248 thesis pages matched, including links and destinations. No reference
exceptions were needed for that comparison. It tests equality in that
pass. A reference can still change on a later pass.

### What prevented an early stop

These are the last reasons at cancellation or the end of a pass. A later
page could still qualify after a miss.

| Reason | FPGA | HoTT | Thesis |
| --- | ---: | ---: | ---: |
| Input stack or remaining source differs | 41 | 15 | 8 |
| Boundary differs | 32 | 3 | 10 |
| Changed region still ahead | 17 | 3 | 8 |
| Same inputs again | 7 | 7 | 6 |
| Changed binary or set of inputs | 1 | 0 | 0 |
| Live PDF object layout | 4 | 10 | 13 |
| Another live key | 0 | 3 | 7 |
| Readback | 3 | 8 | 1 |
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
  command, a repair, distant edits and a stale macro.
- Firefox and WebKit each passed 16 contract tests and opened the FPGA
  book for eight edits. Firefox stopped early six times. WebKit showed
  updates but had no stop before cancellation in that short run.

## Chromium

One cold visit per configuration, with the driver in its worker and files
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

### Memory

The peak of all of Chromium's processes together, from opening the document
through its 100 updates. A normal window can keep checkpoints on disk, and a
private one has less room there.

| Document | Normal window, MiB | Private window, MiB | Private, first response, median / p95 ms |
| --- | ---: | ---: | ---: |
| Article | 762 | 1,050 | 593 / 640 |
| FPGA | 1,336 | 1,850 | 261 / 1,608 |
| HoTT | 1,506 | 1,826 | 229 / 1,094 |
| Thesis | 1,527 | 1,901 | 159 / 1,724 |

All stay below 2 GB. The private windows of the three books ran after a last
fix that releases old checkpoints also after a cancelled update. The others ran
before it.

## What remains

- **N4** can shorten the wait for changed references. A new section or
  label can still show an old number until the auxiliary passes finish.
- **N5** can use lists that identify pictures and drawing operations. With
  0.2.0, a changed image or TikZ page keeps the last PDF and reports a
  pending preview. The list lacks enough information to cover the previous
  text safely. The exact page waits for a PDF.
- **N6** needs the format and worker policy described in N3a, the isolated
  loader, build switch and notices. Pass the viewport and cursor through
  the existing interface and keep cancellation active during idle work.
