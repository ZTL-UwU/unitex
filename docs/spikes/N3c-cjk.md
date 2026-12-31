# N3c. Live edits in Chinese and Japanese

**Horizontal Chinese and Japanese documents can keep later pages after
an edit.** An ordinary edit in both `ctexart` and `ltjsarticle` kept the
three remaining pages. A global spacing change prevented that stop.
Across 1,624 generated edits, 1,032 early stops kept 3,096 pages.
All matched clean runs before idle checking. All 1,624 settled previews
matched too.

## What can stop

The policy adds 21 pinned files and 190 exact command hashes,
three family lookups and a numeric math-font assignment for
horizontal ctex with Fandol and LuaTeX-ja with Haranoaji. A changed
function number or a different font setup can require a full run. Only
the previously reviewed conversions can vary without affecting the
ordered digest. A matching load history alone cannot authorize reuse.
For example, the skip scanners can get a different dimension directly
from TeX without parsing any new code.

The [driver notes](../../packages/compiler-tex/src/lua/README.md#luatex-ja-and-ctex)
describe the four instrumented modules. Both original and observed bytes
are pinned. The replacement is present only for the next synchronous
module load. A fresh run from the first checkpoint repeats this process.
The new observers use the same dirty signal as the kernel. They compare
the values at shipout, including saved parent levels, the initial
dictionary and subsequent writes. A copied level inherits the dictionary
and the set of keys to read. This avoids hashing the whole kinsoku
dictionary on every page. A box marker can still refer to an apparently
unused group, so comparison includes every surviving level. A difference
can outlive the group until the next group replaces it.

The font and glyph caches are derived from pinned inputs and the engine's
font records. The policy checks the origins and contents of generated
constant tables and pins compiled loads separately. The observers also
compare the assigned metric size indices, family lookups including
misses, encodings, and pending selection. The order of iterated keys can
reach TeX, so it counts too. Setup for character ranges, math letters,
callbacks and line spacing is in the ordered digest. Line preprocessing
uses the current line, TeX settings and character ranges. It has no
previous-line state to restore.

Ruby, vertical Japanese, alternate font mappings, unreviewed programs
and Lua-valued whatsits remain on full runs. Keep Korean separate.
Its small number of direct calls hides callback switches and boxes
retained for emphasis and ruby. Reviewing their lifetimes is the next
step before admitting that module.

## Correctness checks

Run the fixed cases with the full bundle and matching engine build.

```sh
node packages/compiler-tex/test/prove-driver.ts ENGINE_DIR BUNDLE_DIR cjk
```

Each horizontal example edits page one, changes a global skip read again
on page three, edits before the class and edits page one again. The
preamble change exercises the first checkpoint. The vertical class,
mixed-direction boxes and
ruby examples must finish without a stop. All compare the finished
preview with a fresh run.

For the larger generated check, each row uses 11 versions of a 13-page
document. Change page 10 after nine explicit page breaks and leave three
more pages. Starting at version zero, take the multiples of steps 1 to 10
modulo 11, returning to zero between steps and stopping at 100 edits.
Capture the complete page sequence at the instant the driver keeps a
suffix, before it can check or replace any page. Compare page data,
links and destinations with a separate clean run per distinct input,
with the kernel and package observers disabled. Also compare the settled
viewer after every edit, even if there was no stop.

| Document | Change | Stops in 100 edits |
| --- | --- | ---: |
| `ctexart` | Punctuation before a physical newline, mixed Latin text | 100 |
| `ltjsarticle` | Grouped `kanjiskip` | 100 |
| `ctexrep` | Global `kanjiskip` | 0 |
| `ltjarticle` | Global pre-break penalty inside a group | 0 |
| `ctexbook` | Five sizes in a group | 14 |
| `ltjsbook` | Roman and sans serif in a group | 50 |
| `ctexart` | Section heading | 100 |
| `ltjreport` | Footnote | 100 |
| `ctexbook` | Inline math | 100 |
| `ltjbook` | Grouped `xkanjiskip` with stretch | 0 |

A further four documents used 13 versions each, all 156 ordered changes
between different versions. Edit pages five to eight respectively,
again with three later pages. Vary the number, punctuation before a
newline, Latin letters and inline math together. Both `ctexrep` and
`ltjsreport` stopped on every change. With a grouped `xkanjiskip` that
also changes width and uses infinite stretch, `ctexart` stopped 156
times and `ltjarticle` never stopped. A global change has to persist.
A local change can also inhibit reuse because surviving levels, font
assignments and the ordered setup history all have to agree.

In four-page package checks, `ctex`, `luatexja` and `luatexja-fontspec`
with `article` each kept three pages. `ctexbeamer` kept two. Korean
ran through all four. All matched the independent clean runs.

### Chinese book

Lu Xun's [吶喊, Project Gutenberg 27166](https://www.gutenberg.org/ebooks/27166)
is public domain in the US. The transcription credits Han Huei Haung.
Keep the text outside the repository. Strip the Gutenberg wrapper, trim
lines, and replace a stray closing brace with full-width punctuation.
Treat one empty line as a hard wrap and two as a paragraph boundary.
This leaves an unusually long paragraph of 61,811 characters in the
latter half of the book. Keep this 106-page version as a stress case.
For the typing test also insert a paragraph break where a physical line
ends in 。！？…」 or ”. This gives 128 pages. Both use `ctexbook` with
a text area of 32 em by 37 em.

For 100 cumulative edits, select evenly spaced long lines beginning
with Han characters between 15% and 90% of the source. Replace the first
character with 人, or 天 if it is already 人. Prepare each location and
let the driver finish checking the retained pages after every edit.
All 100 edits stopped in each version. The 128-page book checked
6,059 pages and the stress case checked 4,981, with no differences.
This checks against continued typesetting from the stop. The independent
clean comparisons above cover the generated documents.

### Three-book replay

The [N3b sequences](N3b-live-edits.md#checks) used the same 555 edits
per book and the same cancellation deadlines. All 9,322 pages checked
on idle matched. Running the three books together, FPGA stopped 450
times and HoTT 496 times, at exactly the same edits as before. The
thesis stopped 507 times, down from 509. Formula edits 510 and 519
(zero-based) at location nine were cancelled after 387 and 385 ms
with key 333314 still live. In N3b both had reached page 32 from page 25
after 490 and 482 ms. This was also the pair that varied between runs
in N3b. No deadline was extended.

## Engine and survey

Engine 0.4.0 clears the recording barriers in the original survey.
The diagnostic run accepts all Lua loads and never reuses a page.
A risk mask of 3 means Lua and callbacks still require a driver review.

The [engine report](N3c-engine.md) describes the changes. With 0.2.0,
even three Latin-only pages in `ctexart` gave risk 67. LuaTeX-ja creates
direction markers in horizontal lists. Type 110 carries a node list that
can hold alternate box dimensions. Type 100 stores group levels and glue
markers. The recorder now compares those values, including nested nodes.
It also tracks the hyphenation exceptions that raised the mask to 579
in several Japanese classes. Beamer's named navigation actions no longer
block reuse. A Lua-valued whatsit still rules out a stop.

## Load survey

One fresh first pass per case with engine 0.4.0, the pinned format and
full TeX Live bundle. Package cases use `article`. The table counts
additional programs relative to the driver before the CJK review.

For reproduction, use the Node session's `loadTools`, one fresh `Engine`
per case, main file `main.tex`, UTC noon on 29 December 2026 and no
starting auxiliary files. Wrap `attach` to collect kind, name and exact
bytes in `trustLua`, call the original observer and override only its
boolean result. Compare each captured file and direct chunk separately
with a fresh `LuaPolicy("main.tex")` to avoid a sticky first refusal.
Step without checkpoint saves until end and read the page and close masks.
Use this block three times with `\newpage` between blocks, or wrap each
block in a frame instead. Do not put a blank line between the final
two lines.

```tex
中文测试，文字。 Latin $x=1$ {\large 中文测试，文字。}\par
中文测试，文字。
中文测试，文字。
```

Substitute `日本語の文章です。` or `한글 문장입니다.` throughout for
Japanese or Korean. The Latin control replaces the whole block with
`Plain Latin.`. The probe uses the packages' default font setup.

Loads count all parser entries. Direct counts expanded `\directlua`
calls, with repeats. Files and the last three columns count only entries
outside the existing policy, checking each separately. Fixed counts
distinct literal programs. Numeric counts distinct expansions followed
by the number of templates in parentheses. These include allocated
function slots, language and register numbers, character ranges, box
queries and font assignments. Free counts other variable programs.
These categories describe the sample only. A template for assigning
function slots must never authorize arbitrary slot numbers.

| Case | Loads | Direct | Risk | Files | Fixed | Numeric | Free |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ctexart` | 4236 | 3969 | 3 | 19 | 30 | 95 (21) | 0 |
| `ctexrep` | 4236 | 3969 | 3 | 19 | 30 | 95 (21) | 0 |
| `ctexbook` | 4236 | 3969 | 3 | 19 | 30 | 95 (21) | 0 |
| `ctexbeamer` | 5066 | 4792 | 3 | 19 | 30 | 95 (21) | 0 |
| `ctex` | 4239 | 3974 | 3 | 19 | 30 | 95 (21) | 0 |
| `luatexja` | 4177 | 3922 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjarticle` | 4185 | 3930 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjreport` | 4185 | 3930 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjbook` | 4185 | 3930 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjsarticle` | 4222 | 3965 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjsreport` | 4222 | 3965 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjsbook` | 4237 | 3975 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjskiyou` | 4242 | 3984 | 3 | 20 | 35 | 131 (30) | 0 |
| `ltjspf` | 4211 | 3954 | 3 | 20 | 35 | 123 (27) | 0 |
| `ltjltxdoc` | 4207 | 3950 | 3 | 20 | 37 | 123 (27) | 0 |
| `ltjtarticle` | 4190 | 3935 | 3 | 20 | 36 | 123 (27) | 0 |
| `ltjtreport` | 4190 | 3935 | 3 | 20 | 36 | 123 (27) | 0 |
| `ltjtbook` | 4190 | 3935 | 3 | 20 | 36 | 123 (27) | 0 |
| `luatexja-fontspec` | 4200 | 3933 | 3 | 20 | 35 | 123 (27) | 0 |
| `luatexko` | 302 | 49 | 3 | 1 | 8 | 0 (0) | 0 |

Two-column classes produced two pages from the three blocks. The
vertical classes are included for comparison only. The `ltjspf` probe
used a title and author after the untitled run reported an error.

The 18 common additional files are `luatexja.lua`,
`pre_append_to_vlist_filter.lua` and 16 `ltj-*.lua` modules.
These are base, charrange, compat, direction-20251230, inputbuf, jfmglue,
jfont-20251230, jisx0208, lineskip, lotf_aux, math, pretreat, rmlgbm,
setwidth-20251230, stack and unicode-ccfix. Chinese adds `jfm-zh_CN.lua`.
Japanese adds `jfm-ujis.lua` and `jfm-ujisv.lua`. Korean adds only
`luatexko.lua` to the existing review. Its eight additional direct
programs are the module load and seven fontspec probes.

The common fixed programs set up callbacks, register commands, load
defaults and compatibility code, set modes, select spacing rules, set
per-character parameters and query TeX. The large number of invocations
comes mostly from initializing character properties. For example,
`ctexart` selected the local or global assignment mode 2,563 times.

## State inventory

Registered functions can scan arguments without another parser event. Even a fixed call can change a later page.

| State | Writers, including registered commands and callbacks | Later use |
| --- | --- | --- |
| Group stack and global mode | Parameter setters, global setters, font assignments and the two registered skip scanners. Stack creation copies a level and discards higher levels. Global writes update every copy. | Yes. Compare live levels and restored parents, all five glue components, per-character penalties, spacing, math fonts and numerals. Boxes can select a level via a marker. |
| Character classes, math letters and line endings | Range setters and toggles, math setup and TeX attributes. The input callback reads the line, catcodes, endline settings and current range. | Yes for the tables and attributes. The callback itself retains no preceding line. Test edits immediately before a newline. |
| Font families and encodings | Registered encoding and family additions in lltjfont and ctex. Probes can also populate negative lookup caches. | Yes. Compare membership and failed lookups, including closure-local tables. |
| Alternate fonts and partially selected fonts | ctex registered clear, set, query and pickup commands, font definition start and finish, font loader and metric callbacks. | Yes. Mapping by family, range and font, current selection, direction and pending definition affect later font use. The selected table's identity can enter an external font name. Refuse unresolved cases. |
| Metrics, glyph classes, CID maps, extra font data and disk caches | Font setup, JFM loading, glyph lookups, cache readers and writers, kinsoku and JIS initialization. | Yes. Only derived data with identical inputs and reviewed origins can be treated as caches. Check generated loads separately. |
| Page and list direction, saved boxes and temporary settings | Direction setters, insertion, adjustment, split, unbox, copy and badness commands, packing, output and shipout callbacks. | Yes for page direction, saved markers, pending restores and box contents. Require quiescent operations or compare pending state. Refuse vertical use. |
| Glue rules and line spacing | Metric rule selection, line skip switches and backup/restore, paragraph, math, packing and line-breaking callbacks. | Yes for selected functions and backups. Original characters, removed markers and adjacent glyphs are list work buffers. Verify reset before reuse. |
| Module search paths, registrations, IDs and hooks | Path clear/add commands, module initialization, function slots, callback priorities and font setup. | Yes. Compare setup and search order. Timing counters only feed diagnostics. |
| Ruby | Ruby commands, counters, saved boxes and data loaded from the preceding run. | Yes. Refuse the module and its generated programs. |
| Korean | Font and punctuation switches, active callback set, forced Hangul markers, emphasis, underline and ruby boxes, registered ruby and glue commands. | Yes. Keep on full runs pending a separate review of switches, delayed nodes and box lifetimes. |

Initialization of vertical fonts and direction helpers also occurs in
horizontal Japanese documents. A refusal based on the presence of the
word `tate` in a load would exclude those documents too.
