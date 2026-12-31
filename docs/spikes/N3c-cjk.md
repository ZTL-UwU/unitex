# N3c. Can a CJK edit stop at a page boundary?

**The engine needs to record user-defined whatsits first.** With every
Lua load accepted in a diagnostic run, even horizontal `ctexart` returned
67 on page one, on both later pages and at close. Bits 1 and 2 are Lua
and callback activity. Bit 64 is a user-defined whatsit. The
[stop check](../../packages/compiler-tex/src/live-stop.ts) rejects it
even for audited Lua. The production policy is unchanged. This is a
preflight result. No early stops or speedups are claimed.

## What is missing from the record

[The node walker](../../tooling/tex-engine/record.h#L776) compares node
type, subtype and attributes. Its [user-defined case](../../tooling/tex-engine/record.h#L956)
sets a sticky risk without comparing the user ID, value type or value.
A page-end Lua observer cannot supply those fields for all of the engine's
saved lists and box registers. Accepting 64 would allow different states
to compare equal.

In the pinned LuaTeX-ja, `ltj-direction-20251230.lua` lines 73–80 create
direction markers even for horizontal lists. Type 110 carries a node
list. Lines 804 and 852–869 read or update dimensions in that list.
`ltj-stack.lua` lines 46–49 write a type 100 group level in restricted
horizontal mode. The packing callback in `ltj-pretreat.lua` uses it to
choose a parameter stack. Glue inhibition and paragraph and box boundaries
also use numeric markers. The risk mask alone does not identify which
marker triggered it.

The engine should compare user ID and value type, then the integer for
type 100 or the recursively recorded, delimited list for type 110,
including an empty list. Preserve refusal for unknown or opaque payloads,
unsafe recursion and unsupported nested nodes. Keep the Lua decision
independent. Test equal copies and changes to just the ID, integer or
nested dimensions in a saved box read on a later page. Recheck these
probes before extending the driver.

There are two additional barriers. The `ltjs` classes that declare
hyphenation exceptions trigger bit 512. Supporting those declarations
requires comparing language-specific exception state or tracking the
ordered mutations with their fully resolved inputs. Other pattern changes
must still block. Default `ctexbeamer` also produces unsupported named
navigation actions on each frame, as in [N3b](N3b-live-edits.md).

## Load survey

One fresh first pass per case with engine 0.2.0, the pinned format and
full TeX Live bundle. Each page repeats a short sentence, Latin, inline
math, a local large size, a paragraph break and two lines of CJK text.
There are three blocks separated by page breaks or three frames. Package cases use
`article`. The probe captured parser inputs and returned true to the
engine for every load solely to isolate other risks. No suffix was reused.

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

The Latin-only control used three pages of plain text. The risk was 3
for `article`, 67 for `ctexart` and 67 for `article` with `luatexja`.
Removing math, CJK characters and size changes did not clear bit 64.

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
| `ctexart` | 4233 | 3968 | 67 | 19 | 30 | 95 (21) | 0 |
| `ctexrep` | 4233 | 3968 | 67 | 19 | 30 | 95 (21) | 0 |
| `ctexbook` | 4233 | 3968 | 67 | 19 | 30 | 95 (21) | 0 |
| `ctexbeamer` | 5063 | 4791 | 67 | 19 | 30 | 95 (21) | 0 |
| `ctex` | 4236 | 3973 | 67 | 19 | 30 | 95 (21) | 0 |
| `luatexja` | 4174 | 3921 | 67 | 20 | 35 | 123 (27) | 0 |
| `ltjarticle` | 4182 | 3929 | 67 | 20 | 35 | 123 (27) | 0 |
| `ltjreport` | 4182 | 3929 | 67 | 20 | 35 | 123 (27) | 0 |
| `ltjbook` | 4182 | 3929 | 67 | 20 | 35 | 123 (27) | 0 |
| `ltjsarticle` | 4219 | 3964 | 579 | 20 | 35 | 123 (27) | 0 |
| `ltjsreport` | 4219 | 3964 | 579 | 20 | 35 | 123 (27) | 0 |
| `ltjsbook` | 4234 | 3974 | 579 | 20 | 35 | 123 (27) | 0 |
| `ltjskiyou` | 4239 | 3983 | 579 | 20 | 35 | 131 (30) | 0 |
| `ltjspf` | 4208 | 3953 | 579 | 20 | 35 | 123 (27) | 0 |
| `ltjltxdoc` | 4204 | 3949 | 67 | 20 | 37 | 123 (27) | 0 |
| `ltjtarticle` | 4187 | 3934 | 67 | 20 | 36 | 123 (27) | 0 |
| `ltjtreport` | 4187 | 3934 | 67 | 20 | 36 | 123 (27) | 0 |
| `ltjtbook` | 4187 | 3934 | 67 | 20 | 36 | 123 (27) | 0 |
| `luatexja-fontspec` | 4197 | 3932 | 67 | 20 | 35 | 123 (27) | 0 |
| `luatexko` | 299 | 48 | 3 | 1 | 8 | 0 (0) | 0 |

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
The size of the list looks manageable. The missing node data is the
reason to stop here.

## State inventory

This is a list of what a review must cover, not permission to trust any
of it. Registered functions can scan arguments without another parser
event. Even a fixed call can change a later page.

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
