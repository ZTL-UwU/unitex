# N3c. Live edits in Chinese and Japanese

**Chinese and Japanese papers can stop early when an edit adds or
removes a list, heading, font change, equation or TikZ drawing.**
All 12 insertion and removal pairs stopped in each language with the
fonts already loaded. Another 120 grouped insertions and removals
per class also stopped, with no difference from clean runs.
The 19-page Chinese and 18-page Japanese papers
each stopped on all 100 text replacements. All 1,740 reused
pages matched clean runs before idle checking. Global spacing changes
still force a full run when the value persists.

Across 1,624 generated edits, 1,032 early stops kept 3,096 pages.
All matched clean runs before idle checking. All 1,624 settled previews
matched too.

## Adding and removing elements

Use five pages with amsmath, booktabs and TikZ. Page one uses all
the elements so that fonts and packages have already been loaded.
Insert one element on page two, then remove it. Later pages contain
a list, math, bold text and centered text. Each entry counts early
stops for both operations. All insertions matched fresh runs.
The English column is the same probe with Latin text and `article`.

| Element | English | Chinese | Japanese |
| --- | ---: | ---: | ---: |
| Word | 2/2 | 2/2 | 2/2 |
| One-item list | 2/2 | 2/2 | 2/2 |
| Two-item list | 2/2 | 2/2 | 2/2 |
| Inline math | 2/2 | 2/2 | 2/2 |
| `align*` | 2/2 | 2/2 | 2/2 |
| Bold text | 2/2 | 2/2 | 2/2 |
| Grouped `large` | 2/2 | 2/2 | 2/2 |
| Centered text | 2/2 | 2/2 | 2/2 |
| Table | 2/2 | 2/2 | 2/2 |
| Unnumbered heading | 2/2 | 2/2 | 2/2 |
| TikZ line | 2/2 | 2/2 | 2/2 |
| Inline and paragraph boxes | 2/2 | 2/2 | 2/2 |

The generated version sets `kanjiskip` globally to 1 pt and locally
to 2 pt inside a group on page two. Insert each element inside the
group and remove it again. Print the skip before leaving the group and
again on page three. Repeat the cycle five times. In each class all
120 edits stopped after page three and kept two pages. All 480 retained
pages matched clean typesetting at the stop and again on idle.

Four further edits per class added and removed a persistent 5 pt
global skip and a new character range. None stopped. The new range
(U+65E5 to U+65E6 in range 8) triggered an unreviewed command.
The ordered digest still includes even the known range assignments.
All eight completed previews matched clean runs.

The old ordered history counted every last-box hook, direction probe
and assignment of local or global scope. A new list could therefore
prevent a stop even when nothing on later pages could tell the
difference. The driver now compares the last scope (including unset),
the surviving writes to observed tables, and the TeX record. The
[command review](../../packages/compiler-tex/src/lua/README.md#repeated-commands-in-the-body)
lists the writers and readers. First-time font setup can still prevent
reuse. This test isolates changes made after setup.

## Papers and everyday packages

The last-box hook for lists, alignment rows and captions formerly
prevented any stop in these examples. It changes the tail of the current
TeX list, sometimes unwrapping a box or freeing and clearing the saved
dimensions on a direction marker. The resulting box, links between
nodes and any remaining marker values are part of the engine record.
Only diagnostic timing survives separately in Lua. The character
commands reset a TeX parameter. The math family and font number
select an observed stack entry. The pgfplots catcode table number stays
in the ordered digest.

The longer tests use a 19-page `ctexart` paper and an 18-page
`ltjsarticle` paper. Both have a title, abstract, contents, 15 numbered
sections about sampling error, a bibliography and an appendix. Each
section starts on a fresh page and includes prose, an enumerated list
with a footnote, a theorem, aligned equations, a captioned table,
a TikZ drawing, a link to the first section and a citation.

For each paper, change A to B and back at ten sites, then repeat this
cycle five times. The sites are a heading with a stable short title,
a list item, its footnote, a theorem, an equation, a caption with a
stable short form, a table cell, a TikZ node, text beside a reference
and a bibliography entry. The 100 edits per paper exercise repeated
restore and reuse over 11 distinct source versions. All 200 stopped.
Each paper kept 870 pages. At every stop the entire preview matched
the independent clean result for those files before the idle check.
All idle checks and settled previews matched too.

Another six edits per paper changed and restored the contents heading,
a cross-reference target and a citation key. Both cross-reference changes
stopped in each language, keeping eight pages each time. The contents
heading changes kept 16 pages each in Japanese. In Chinese the input
stacks differed. Changing the citation key in either language required
a new pass with different auxiliary inputs. These six stops and all
12 settled previews matched clean runs.

For the feature probes, put the feature before a page break, edit
Latin text on the next page and leave two more pages. A yes means
the driver stopped and both retained pages matched on idle. These
are checks of specific examples, not blanket package approvals.

| Feature | Chinese | Japanese |
| --- | --- | --- |
| Theorems, proofs, align, amssymb and bm | Yes | Yes |
| Booktabs, caption, multirow, longtable and tabularx | Yes | Yes |
| Lists, enumitem, footnotes, quotes and multicol | Yes | Yes |
| Abstract, center, verbatim, minipage and margin note | Yes | Yes |
| Underlining, strikeout, color and boxes | Yes | Yes |
| Hyperref, cleveref, subcaptions and citations | Yes | Yes |
| Algorithms, siunitx and tcolorbox | Yes | Yes |
| TikZ and a pgfplots function plot | Yes | Yes |
| C listing with a non-Latin comment | Yes | Yes |
| Grouped `ltjsetparameter` in the body | Yes | Yes |
| BibTeX with `gbt7714-numerical` | Yes | Yes |
| Chapter, contents and a PNG in `ctexbook` | Yes | — |
| Explicit Fandol Song with bold and Kai italic | Yes | — |
| Chinese numerals, family, spacing and size | Yes | — |
| Explicit Harano Aji Mincho via `luatexja-fontspec` | — | Yes |
| Vertical Japanese and ruby | — | No, excluded direction or module |

The Chinese formatting probe initially included `\punctstyle`, which
was undefined in this configuration. The successful retry omitted that
command. The explicit Japanese font initially triggered an unreviewed
fontspec Han script query. Pinning the single call made the retry stop.

In the fixed full-bundle test the short papers each stopped on page two
and kept two pages. A separate 141-line listing explicitly inserts the
callback before the environment inserts it again. Editing its first
line stopped inside the listing on page one and kept five Chinese or
four Japanese pages, including text after removal. The clean and idle
comparisons matched. A second insert while active does nothing. The
two pinned definitions and every insert and removal enter the ordered
digest. The callback builds its output afresh from one line, catcodes
and the line-end character count. A page break therefore needs no
separate buffer snapshot.

The unit test uses a synthetic module with the four stack writer sites
at the pinned line numbers. It substitutes a digest only inside the test,
checks refusal of the original mismatch and removal on restore and on
the next parser load, then executes the observed stand-in in the real
engine. It checks local and global writes and dropping and recreating
a copied level without bundling any package sources.

## What can stop

The policy adds 21 pinned files and 187 exact command hashes,
plus fixed calls and restricted numeric forms for
horizontal ctex with Fandol and LuaTeX-ja with Haranoaji. A changed
function number or a different font setup can require a full run. A matching load history alone cannot authorize reuse.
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
in N3b. No deadline was extended. An isolated repeat was interrupted
before the final edit. A fresh isolated run completed all 555 edits with
exactly the same 507 stops as the parallel run. The two missed edits
were cancelled after 375 and 381 ms. All 1,768 checked pages matched.
The previous stop count was therefore missed by two in both full runs.

## Browser measurements

Each row uses a new Chromium profile and the built driver with local
TeX Live and format files. Time to first page includes opening the
driver. Peak memory is summed proportional set size of the browser
processes, sampled every 250 ms, including the idle browser. The
Japanese book is 470 six-line paragraphs of prose in `ltjsbook`.
These timings predate the additional commands for papers above.

For typing, prepare a paragraph near the middle of each book and
insert 100 consecutive characters. Start the clock at each update.
Count a repaint only when the preview actually carries a changed page
in view. As in N3b, interrupt after a stop and preview or 350 ms after
the first preview. This measures delivery of the preview page, excluding
rendering in the viewer and the later check on idle.

| Book and pages in view | First page, ms | Idle / peak MiB | Repaints | Median / p95 repaint, ms | Stops |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chinese, 63 | 6,870 | 168 / 1,262 | 100 | 52 / 56 | 25 |
| Japanese, 27 | 8,593 | 166 / 1,194 | 36 | 32 / 51 | 33 |
| Chinese, 63–64 | 6,969 | 168 / 1,224 | 100 | 90 / 96 | 25 |
| Japanese, 27–28 | 8,645 | 168 / 1,156 | 100 | 62 / 66 | 33 |

The two-page runs capture every insertion and meet both typing targets
of 100 ms median and 300 ms p95. The 37th Japanese insertion moved
the change onto page 28. Keeping only page 27 in view misses the last
64 repaints. The paired run delivered 36 changes on page 27 and 64 on
page 28. Completing a page in view can be fast even when the insertion
moves lines on later pages and the engine cannot stop.

Ten one-character replacements at each of ten locations gave 100
repaints at 25 / 44 ms in Chinese and 90 at 27 / 34 ms in Japanese.
Both runs stopped 100 times. The 106-page Chinese stress case missed
both targets. At the middle of its very long paragraph the source
lookup returned no target page. First responses took 846 / 866 ms,
with no measured repaint or stop. With ten locations, seven lookups
failed and only 29 updates repainted the requested page (23 / 847 ms).
Two of the 100 requests repeated the existing character. The long
paragraph forces replay from far before the cursor. Paragraph boundaries
matter even when the resulting pages can be reused.

### Digest cost

In separate Node draft passes, measure from an extra parser notification
just before publication to another just after it, with checkpoint saving
off. This includes the digest of kernel and CJK tables and the normal
notification, plus the timing calls. It excludes mutation hooks between
pages. Publication stayed below 1% in all three runs.

| Book | Calls | Publication, ms | Run, ms | Share |
| --- | ---: | ---: | ---: | ---: |
| Chinese | 128 | 14.16 | 8,026 | 0.176% |
| Chinese stress case | 106 | 12.35 | 7,519 | 0.164% |
| Japanese | 56 | 7.44 | 8,359 | 0.089% |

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
