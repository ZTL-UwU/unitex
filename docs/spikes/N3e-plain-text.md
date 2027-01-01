# N3e. Stopping before pages of prose

Adding or removing bold text, a list, centering or a heading in an
English article now lets the driver reuse the last two pages of prose.
With engine 0.5.0 the driver stopped on **18 of 20 edits**, up from 10. Both footnote
edits still reached the end. Chinese also stopped 18 times. German
stopped 16 times, including both changes to bold text but neither
change to the heading.

Across 1,700 structure edits, 1,488 stopped, up from 1,252. All
2,832 retained pages matched clean output. Instruction counts grew by
at most 0.88%. The [elapsed times](#time) did not establish a 1% bound.

The driver in the repository still uses 0.4.0. All new numbers below
use the local engine and its matching format.

## What TeX needed

The [N3d control](N3d-packages.md#additional-edits) uses five pages.
Page one already contains the ten variants. Insert one on page two,
remove it, then try the next. Pages three to five contain prose.
For Chinese use `ctexart` with Chinese text. For German use `article`
with Babel and `ngerman`.

On 0.4.0 these were **all** the keys blocking the English control
after pages three and four. Both directions gave the same results.
The table shows the first later use after page three and what happened
when the driver went one page further.

| Edit | Key | Later use in 0.4.0 | What touched it |
| --- | --- | --- | --- |
| Bold, list, center, heading, footnote | `reserved@a` | Page 5, flags 7 | At the outermost level, `\@checkend` defines it to be `document` and compares the new value |
| Bold, heading | `reserved@b` | Pages 4 and 5, flags 3, also at close | `\@startcolumn` locally lets it equal `\@deferlist`, expands that list and leaves the group |
| Footnote | `0x80000006`, `0x80000007` | Flags 15 on page 2, no later row | The superscript in `\@makefnmark` sets up maths at footnote size. Both tables are always compared |

There was no save for `reserved@a`. The scanner had already marked
the old meaning as read when fetching the destination. The old
`record_lhs_depth` check came after setting bit 1. It controlled
dependencies on line and object numbers. Changing only the save
could therefore recover none of the ten missed stops. Separating
the destination as well accounted for eight.

| Prose control | Stops | Retained pages | Only remaining blockers |
| --- | ---: | ---: | --- |
| English, 0.4.0 | 10 | 26 | As above |
| English | 18 | 42 | Maths tables |
| Chinese | 18 | 44 | Lua state for the footnote |
| German | 16 | 40 | Maths tables, and closing reads for the heading |

For both Chinese footnote edits the Lua state already differed on
pages two through four. The driver did not reach the key comparison
there. The insertion also touched both maths tables on page two.

For the German heading, closing code reads `reserved@c` on insertion
and both `reserved@c` and `reserved@d` on removal. Tracing Babel's
auxiliary input showed a skipped conditional in the lookahead code
and a local reassignment of the same value. Both still count.

## The rule

Follow the binding that was in force when the page started. Only
fetching a redefinable destination in normal scanning away from an
alignment delimiter can skip a read of the old meaning. The scanner
passes this choice down one fetch. A nested scanner or Lua callback
gets its usual reads. A right-hand side like `\let\a\a` or
`\edef\a{\a x}` still observes the old value.

A local save now carries the origin of the binding as well as its
dependencies on lines and objects. Only the first assignment at
that level needs the save. A read of the temporary value needs
nothing from the previous definition. On restoration, resume tracking
reads of the original binding. TeX discards a save superseded by a
global assignment. If a save of an incoming binding survives shipout,
charge it as a read. Compare saved values and the decision to restore
or discard them at the boundary. Even a global definition with the same
value as the local one can change that decision.

The dangerous case is a page that neither needs nor replaces the
incoming binding. After `{\def\a{B}\a}` the next page can still expand
the original `\a`. Leave bits 1 and 2 clear. The driver already skips
that row when looking for the first use, even if bit 4 installs a
digest. It continues through later pages and closing reads. No change
to the index or the page format was needed. The [engine contract](../../tooling/tex-engine/README.md#which-binding-a-page-needs)
lists the conservative cases and the state kept in a checkpoint.

## Structure edits

Capture the full preview as soon as the driver keeps pages, before
idle work. Compare page lists, links, destinations and unfollowed
actions with an independent clean run from the first line, with the
observers removed. As in N3d, reuse that reference only for identical
source bytes in the same case. Check the settled viewer on every edit
as well. Each control used 11 clean inputs.

The [two N3d sets](N3d-packages.md#adding-and-removing-structure)
repeat each sequence to 100 edits. The first ten rows have maths
and bold text later. The last seven are the [additional cases](N3d-packages.md#additional-edits)
with a much plainer suffix.

| Case | 0.4.0 stops | 0.5.0 stops | Pages checked |
| --- | ---: | ---: | ---: |
| Microtype | 94 | 94 | 132 |
| Microtype with tracking | 100 | 100 | 200 |
| Babel English and German | 80 | 88 | 168 |
| Babel provide=* | 80 | 88 | 168 |
| Polyglossia German and English | 88 | 88 | 168 |
| Polyglossia French | 80 | 80 | 110 |
| Polyglossia Spanish | 80 | 80 | 110 |
| Unicode maths by filename | 100 | 100 | 142 |
| Libertinus italic range | 100 | 100 | 142 |
| Libertinus bold version | 100 | 100 | 142 |
| Babel French | 50 | 90 | 220 |
| Babel Turkish | 50 | 80 | 200 |
| Polyglossia Czech | 50 | 70 | 160 |
| Polyglossia Polish | 50 | 70 | 150 |
| Polyglossia Ukrainian | 50 | 70 | 170 |
| Microtype with newpx | 50 | 90 | 220 |
| STIX Two Math | 50 | 100 | 230 |
| **Total** | **1,252** | **1,488** | **2,832** |

All retained pages and settled previews matched, using 207 distinct
clean inputs counted per case. Separately, the twelve insertions and
removals with lists, maths and bold text later in `article`, `ctexart`
and `ltjsarticle` stopped 24 times each and matched 44 retained pages
each. These 72 edits are outside the 1,700.

### What still waits

As a diagnostic only, suppress the remaining token fetches inside
`record_lhs_depth` in a separate build. Repeat each missed insertion and
removal where only names blocked at a candidate boundary. This gained
one insertion in the German control and one heading insertion each in Babel
French and Turkish. The English and Chinese misses had other blockers.
With five repetitions per case those two gains
would amount to 10 of 1,700 edits. No other sampled pair gained a stop.
Even an unexpanded token can be outer or act as a delimiter. In skipped
text a name let to a conditional, `\else`, `\or` or `\fi` can change
which text is executed. These reads stay in the release build.

The maths tables alone blocked both footnote edits in the English and
German controls, and 50 edits across Babel Turkish, Polyglossia Czech, Polish
and Ukrainian, and microtype with newpx. The tables contain the family
fonts and parameters for maths. The superscript in the footnote mark
can change them even if no later text contains a formula. A separate
change could track reads of the relevant family, style and parameter,
including implicit uses while building and converting maths lists.
It would also have to track local restoration, font setup and Lua
access. Until all readers are covered, keep comparing the whole tables.

## Bindings and checkpoints

[bindings.mjs](../../tooling/tex-engine/test/bindings.mjs) generated 2,048
programs. Each uses a separate stack of binding identities as its oracle.
The eleven choices vary the initial definition, reads, repeated assignments,
global and local writes in nested groups, and page breaks around the two
restorations. At a wait in the inner group, save the checkpoint, close
both groups and write another global definition. Undo only the marked
blocks and resume. Bits 1 and 2 matched the model on every page. The
model charges an incoming save still open at shipout and the first
update of an incoming binding at its own group level.

Paired runs vary the entering definition and check for a blocker in
both directions, including a token list whose expansion controls the
width of a rule after intervening pages. The fixed cases also cover
undefined names, arithmetic, aliases for conditionals and alignment
delimiters, outer commands, tracing, error recovery and Lua access.
The [driver test](../../packages/compiler-tex/src/live-stop.test.ts)
checks delayed reads and closing code with and without an intervening
permanent replacement.

A local `\font`, `\letterspacefont` or `\copyfont` can change an outer
`\nullfont` binding. TeX skips the save when the first assignment is
equal, then writes a font ID into the same slot. The first build kept
only bit 1 and reused the old digest. Both 0.4.0 and that build also
missed a write when `tex.enableprimitives` installed a primitive under a
name already recorded as undefined. Recording the direct writes gives
flags 7 and a new digest in all four tests. A comparison on page four
blocks reuse after pages two and three in both directions.

The audit also covered box, glue and token registers. These numeric slots
get fresh digests whenever touched, even on reads. Taking a box marks a
write. In-place list changes and token appends go through the register
accessors. Lua register setters use the definition functions, as does
`tex.definefont` for the name. It supplies the final ID in one step.

## Three books

All 902 page lists, links, destinations, PDFs and auxiliary files
matched 0.4.0. No page gained or lost a record row. No value digest
changed. On every page the size of the rows and spellings was identical
to 0.4.0, including the largest record. The following counts compare
rows by key. The last column counts names no longer read at close.

| Book | Pages | Rows | Changed flags | Changed boundaries | Fewer closing reads |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 263 | 882,722 | 169,820 | 62 | 16 |
| HoTT | 462 | 1,413,237 | 227,447 | 56 | 33 |
| Thesis | 177 | 719,241 | 169,451 | 11 | 14 |

The changed boundaries include the cancellation test on live saves.
Most flag changes removed bit 1, bit 2, or both. Enabling primitives
added bit 2 to 16 rows, all on the first page (five in FPGA, five in
HoTT and six in the thesis). These include `IFTEX@detokenize` and
`pgfutil@luaescapestring` in all three books. Another 20 rows gained
bit 1 on input level two (`0x80030002`). Narrowing the destination
exception also removed the blanket suppression of line dependencies
during that scan. No closing reads were added.

The FPGA replay initially found a difference at byte 1,306,112 on page
217. Its 334,102,528-byte heap has 1,305,088 blocks. With the table
starting at byte 1,024, that address is the first byte **past** the
active marks. The instrumentation marks two or four blocks with one
store. The bytes immediately beyond the active table were 1, 0, 0.
The replay now clears those three reserved padding bytes along with
the marks. The full-memory comparison and byte checks of the replayed
output are unchanged.

The full suite then matched all 334 restores per book. Of those 1,002
restores, 120 in FPGA, 173 in HoTT and 197 in the thesis started from
paragraph waits. Each book also matched at close.

### Book replays

Replay the [N3d sequences](N3d-packages.md#regression-checks) with the same
cancellations and deadlines. Every stop decision matched across 1,665
updates. All 9,322 pages checked on idle matched. These are the checks
that had time to run before cancellation. The books did not get an
independent clean run for every interrupted edit.

| Book | Edits | Stops in both versions | Pages checked on idle |
| --- | ---: | ---: | ---: |
| FPGA | 555 | 450 | 2,384 |
| HoTT | 555 | 496 | 5,170 |
| Thesis | 555 | 507 | 1,768 |

For each miss, look for any eligible boundary where only names blocked
the comparison. Even removing all those reads could help at most seven
of the observed edits. All seven involved maths. In HoTT the keys were
the pair `@@math@bgroup` and `@@math@egroup` once and the opening
parenthesis command twice. In the thesis the four cases involved
`@gnewline`, `@newline`, `@xnewline` and the line break command.
This is an upper bound. A name can also have a real consumer and another
check could still fail.

## Time

**The 1% elapsed-time target is unconfirmed.** Instruction counts were
repeatable to about 0.1% per engine and book. All three increases were
under 1%. Wall times varied more than that. Some medians exceeded 1%
even after pairing the runs. These measurements include full typesetting
and recording in Node.

As in [N3c](N3c-engine.md#time), alternate the versions, with three runs
per engine and book and a fresh process each time. Run the three books
in parallel. Count user-mode instructions of the process. Time the book
from the first step through closing. The first implementation cost 1.29%
more instructions for the thesis. Checking the existing flags before
classifying a token, avoiding repeated writes to the same slot and
skipping the reset of unchanged save tags reduced that to 0.88%.

| Median | FPGA | HoTT | Thesis |
| --- | ---: | ---: | ---: |
| Instructions, 0.4.0, billions | 184.414 | 217.083 | 362.796 |
| Instructions, 0.5.0, billions | 185.127 | 217.711 | 365.982 |
| Difference | +0.39% | +0.29% | +0.88% |
| Time, 0.4.0, seconds | 15.767 | 20.019 | 29.156 |
| Time, 0.5.0, seconds | 15.904 | 20.392 | 30.920 |
| Difference | +0.87% | +1.86% | +6.05% |
| Difference between fastest times | +0.63% | −2.12% | +2.77% |

For a second check, start both versions together on separate physical
cores and swap cores each time. Run six pairs per book, again with the
three books in parallel on the same shared machine. The median times
changed by +1.73%, −0.45% and +0.60% respectively. Taking the change
within each pair first gave medians of +1.85%, −0.20% and +2.11%.
The individual FPGA pairs ranged from −0.04% to +17.60%. No pairs
were dropped. This spread prevents resolving a 1% wall-time change
reliably here.

### Typing

Use the [N3d papers and controls](N3d-packages.md#typing-in-the-papers),
one Node process per 21-page document. Insert 100 characters one at a
time in experiment eight. Measure delivery of the first preview including
page 10 or 11, before viewer rendering. Cancel once that preview and a
stop have both arrived or 350 ms after the preview. Every update produced
a visible page and a stop. Memory is resident process size after opening
and peak resident size.

| Paper | First page, ms | After open / peak MiB | Median / p95, ms | Stops |
| --- | ---: | ---: | ---: | ---: |
| German control | 1,755 | 577 / 607 | 34 / 37 | 100 |
| German | 2,038 | 621 / 636 | 41 / 46 | 100 |
| Maths control | 1,777 | 589 / 620 | 30 / 32 | 100 |
| Maths | 4,466 | 830 / 889 | 31 / 33 | 100 |

## Build and release

Two clean runs of `build.sh` with TeX Live passed the engine tests and
produced the same bytes in all five files.

After correcting the direct writes, we repeated the binding tests,
the three prose controls, the 1,700 structure edits and the comparison
of all three books with 0.4.0. The supplemental edits, book replays,
full restore suite and timings above used the earlier 0.5.0 build.

Move the package, source notice, lockfile and [driver pins](../../packages/compiler-tex/src/pinned.ts)
together. Regenerate the format with ID `0x55580103` against the same
TeX Live bundle and invalidate old checkpoints. The driver trials used
the new Wasm, script and format and replaced two startup hashes in memory
only. Update the corresponding entries in [the Lua review](../../packages/compiler-tex/src/lua/review.json)
when moving the driver. Keep the checks exact.

| File or startup entry | SHA-256 |
| --- | --- |
| `luatex.wasm` | `bddf98c8ccbfb02e5edc01863b3f917e2f8554735d9c3bd1c33627803946883f` |
| `luatex.mjs` | `58d76446771c17a024ef3485dff02698a9b2fc32252f963b29053f0b6c39b305` |
| `tex-engine-0.5.0.tgz` | `b35c035d546cc76aedbd5ef1a3d8be45fbd91ca3b05be882e0dd5176fa7bb397` |
| `lualatex.fmt` | `30d81ffc367e4cf43d520f7b69f727cc5c4afc888fe415837808ce27ebfa5eec` |
| `register` | `eb9f6a680230146d09fc6249521cee720768fef3352ce8c4ccb795665990d962` |
| `unicode` | `fffe2ffb6355d4b5718b89ddde45abe5c34bf0eb2400c5b3b2dff80c2d7f43b5` |
| `tex-engine-0.5.0-source.tar` | `2241d40276ef226a6d80c13e4d843a8bbc00ba4302f994c64b7780e9c8fb5785` |

The generated Unicode module changed order. Loading both registers
and recursively comparing the integer array, the arguments passed to
the Unicode stage table deserializer and the other data gave identical
keys and 472,113 equal scalar fields, including 460,232 in the integer
array. These are checks of the generated data. The driver continues to
refuse unreviewed code.
