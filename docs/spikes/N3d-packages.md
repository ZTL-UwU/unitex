# N3d. Early stops with LaTeX packages

Babel can now stop in French, German and multilingual documents with
Latin, Greek or Cyrillic text. Polyglossia can also stop in French,
German, Czech, Polish and Portuguese. Both support the Turkish examples.
Microtype stopped with newpx, newtx and Libertinus, and unicode-math
with STIX Two, Pagella, XITS and Libertinus Math. The tested KOMA,
memoir, beamer, llncs, elsarticle and revtex4-2 documents stopped.
IEEEtran needed physical page breaks. The Arabic and Hebrew cases,
acmart, minted's shell probe and arbitrary user Lua still require a full run.
The driver uses engine 0.4.0. All 300 edits across three 21-page
papers stopped and matched clean output.

## Wider review

Locale initialization now accepts a literal name and a repeated slot
number. The Polyglossia loader must install the language it requests.
Font queries take a restricted font identifier, language tag and script.
The driver still compares setup in order. The new font cases needed
an exact location order, the Libertinus kerning definition and the
source and dump of a formatter for unused font lookups. ACM also reads
the output PDF size and emits font metadata. Draft output cannot supply
a stable PDF size and the metadata commands are outside this review.

Two observers read state inside pinned modules. As for CJK, each
override lasts one synchronous parser load. See the [review
notes](../../packages/compiler-tex/src/lua/README.md#languages-and-fonts)
for the write sites and the fields overwritten before node copies.

| State | Writer | Reader and comparison |
| --- | --- | --- |
| French spacing | Glue parser and kerning callback | Compare parsed glue and character choices, attribute IDs, penalty and the three cached space parameters per font |
| LuaVlna initials and skip attribute | Initial detector and module setup | Compare the partial initial and attribute number. Keep literal settings for single letters, compounds and hyphens in order |
| Turkish input conversion | Callback installation and removal | Keep both commands in order. The converter reads one line at a time |
| Latin punctuation | Module initialization and activation | Fixed rules, ordered calls and the same attribute comparison as French Polyglossia |

In separate 19-page drafts, publication took 0.76 ms in 3,434 ms
for the French paper (0.022%) and 2.18 ms in 1,521 ms for Czech
prose with initials, short words and units (0.143%).

### Languages, fonts and classes

The wider sample contained 67 documents. Changing a word on the first
page stopped in 64. The Lua policy admitted 65, including IEEEtran. Each language case used text in that language in a
heading, bold and italic text, a footnote and a list. For example, the
French sample included « Oui ! » and Parle-t-il ?, the Czech sample
included Př. 5 km v lese and Ch. Novák, and the Ukrainian and Greek
samples used Cyrillic and Greek text. The table groups identical outcomes.

| Document | Stop | What was exercised or what blocked reuse |
| --- | --- | --- |
| Babel italian, portuguese, brazilian, dutch, polish, czech, slovak, swedish, danish, norsk, finnish | Yes | Locale setup with Latin script |
| Babel hungarian, romanian, catalan, croatian, slovene, british, american, UKenglish, latin, naustrian, nswissgerman | Yes | Same setup with distinct names |
| Babel vietnamese, estonian, icelandic, galician, basque | Yes | Local letters and punctuation |
| Babel ukrainian, bulgarian, russian, greek | Yes | Libertinus Serif, Cyrillic and Greek |
| Babel turkish, french | Yes | Input conversion and French spacing callbacks respectively |
| Babel hebrew | No | Locale excluded |
| Polyglossia italian, dutch, swedish, turkish, latin, english, ukrainian | Yes | Language loaders, font probes and Latin punctuation setup |
| Polyglossia portuguese, polish, czech | Yes | LuaVlna loaded with each |
| Microtype with Latin Modern, Libertinus, newpx, newtx, T1 or TeX Gyre Pagella | Yes | Font order, kern settings and diagnostic formatter |
| Microtype with memoir, scrbook, beamer, final settings or small caps and typewriter | Yes | Beamer used four frames. The comparison captured unfollowed actions from the page event before the viewer discarded them |
| unicode-math with STIX Two Math, Pagella Math, XITS Math, Libertinus Math or fontsetup | Yes | Included a range of math alphabets and styles |
| Fira Sans and Fira Mono | Yes | fontspec |
| German scrartcl with microtype, csquotes, siunitx, listings, graphics, lists, geometry, headers, spacing, notes and hyperref | Yes | Combined setup |
| llncs, elsarticle, revtex4-2 | Yes | Class with ordinary text and maths |
| IEEEtran | No with newpage, yes with clearpage | A column break left too few physical pages. Four separate pages kept two |
| acmart | No | PDF size query. The example also reported an undefined control sequence |

Two additional cases both stopped. One loaded English, Italian,
Spanish and ngerman, then imported Dutch with `babelprovide` in slot
five. The other selected automatic punctuation and thin colon space
with `frenchsetup`. Across these and the 67 original cases, the 66
stops retained 198 pages. All matched fresh output. The IEEEtran
repeat with physical page breaks is separate.

### Additional edits

Each row used 100 edits to a five-page article. Insert and remove each
of ten variants on page two, cycling five times. The first page already
uses the variants. Compare at the stop and after settlement by the same
method as the first structural run below. All 700 settled edits and
all 870 retained pages matched. The seven rows used 76 distinct clean
inputs. The STIX text had no punctuation to strip, so those two
variants shared one input.

| Case | Stops | Retained pages |
| --- | ---: | ---: |
| Babel French | 50 | 130 |
| Babel Turkish | 50 | 130 |
| Polyglossia Czech | 50 | 120 |
| Polyglossia Polish | 50 | 110 |
| Polyglossia Ukrainian | 50 | 130 |
| Microtype with newpx | 50 | 130 |
| STIX Two Math | 50 | 120 |

Plain text, text stripped of punctuation, a larger size, a table and
the unit or maths variant stopped in both directions. Bold text, a list,
centering, a heading and a footnote ran to the end in every row. A plain
English article without language packages gave exactly the same five
misses on both N3c and N3d. Adding bold text and a list to the following
page let nine of ten variants stop. Only the footnote still ran to the end.

| English control, one insertion and removal per variant | Stops | Retained pages |
| --- | ---: | ---: |
| N3c, prose on later pages | 10/20 | 26 |
| N3d, prose on later pages | 10/20 | 26 |
| N3d, bold text and a list on the next page | 18/20 | 42 |

In French the comparison after page four still found a later incoming
read of `reserved@b` after bold text and headings, and of `reserved@a`
after lists, centering and footnotes. The same keys blocked removal.
Tracing assignments and expansions on the unedited French suffix
showed where LaTeX uses these keys, even on pages of prose.

- After shipout, `\@startcolumn` saves `\reserved@b` in a group,
  lets it equal the deferred float list, expands that list (empty here)
  and restores the old binding.
- At `\end{document}`, `\@checkend` defines `\reserved@a` to be
  `document` and compares that new value with the current environment
  before the last page ships.

Neither operation needs the old meaning for the expansion or comparison.
The page record does not identify the instruction that set its read bit.
See [why a save can look like a read](#why-the-driver-still-waits).

The French paper used the same 15 experiments and ten edit locations as
the German paper below, with English and French Babel, French quotations,
colons, questions and exclamations. All 100 edits stopped. All 1,050
retained pages and all 100 settled previews matched the 11 clean inputs.
In a shorter test, changing Oui to Non inside guillemets kept two pages.
Replacing the whole page label instead left key 333288 live and ran to
the end. Applying and restoring each of `NoAutoSpacing`, thin colon
spacing via `frenchsetup` and a changed `FBcolonspace` via `FBsetspaces`
gave six full runs. All six matched clean output.

## First review

These results precede the wider review above. Change one word on the first of four pages. Of 43 cases, 31 stopped
and retained 90 pages in total. Every stop matched clean output before
the idle check. The counts include the recoverable error below. Two
cache checks and the Arabic font check were run separately.

| Case | Stop | Coverage or blocker |
| --- | --- | --- |
| microtype default, tracking, textls, microtypesetup | Yes | Font tests and spacing requests return immediately to TeX. Ligature writes stay ordered |
| Babel german, ngerman, spanish, russian and greek | Yes | Pinned locale and script setup. These single-language probes use Latin text |
| Babel English and ngerman | Yes | German shorthand, inline English and a language change |
| Babel provide=* | Yes | English and German. Replacing german with ngerman produced an ini error, preserved on reuse |
| Babel french | No | Now stops with the observer described above |
| Babel Arabic with and without bidi=basic | No | Unreviewed locale or Arabic setup. The bidi example used Amiri |
| Babel, microtype, csquotes, biblatex, hyperref and cleveref | Yes | article, scrartcl and scrreprt each kept two pages. No Biber run required |
| Polyglossia german, ngerman, spanish, french and German with English | Yes | Language IDs compared. French uses the default punctuation options |
| Polyglossia russian and greek | Yes | With Libertinus Serif and Cyrillic or Greek text. Latin Modern gave script errors and no stop |
| Polyglossia Arabic | No | Latin Modern gave script errors. Amiri succeeded but its Arabic font probes remain outside the review |
| unicode-math | Yes | Latin Modern Math by name and filename, fontspec with a Libertinus range and a separate bold version |
| minted, draft, frozencache and placeholder | No | Shell probe, even with the two supplied cache files |
| luacode alone | Yes | No additional program |
| luacode with user directlua and luaexec | No | Unknown user assignment. Keep free code refused, even if a particular snippet appears harmless |

A second group within the 43 cases included a contents page, section,
list, theorem, table, caption, TikZ, listings, citation and bibliography
together. Microtype, bilingual Babel, bilingual Polyglossia, French
Polyglossia, the two maths versions and luacode alone all stopped.
The minted placeholder still hit the shell probe.

## Survey before changing the policy

Two pages per case with engine 0.4.0 and TeX Live 20260301. For every
parser load a fresh copy of the old policy decided whether to list it.
The survey returned true to the engine even on a refusal, so the closing
risk below excludes 131072. The normal driver sets that bit on the first
refusal. Risk 3 means Lua and callbacks, 524291 adds a TeX error.
Counts are distinct refused chunks, including files.

| Input | Count | Risk | Files and expanded commands outside the review |
| --- | ---: | ---: | --- |
| microtype | 70 | 3 | require, microtype.lua, module version, if_str_eq, if_int, if_dimen and name_to_slot |
| tracking, textls and microtypesetup in text | 103 | 3 | Also if_opentype_font, add_ls and noligatures |
| Babel german, ngerman, spanish, russian | 8 each | 3 | Two initializers, helpers, attribute lookup, script blocks, nohyphenation, locale and script assignments |
| Babel greek, arabic | 9 each | 3 | Also set_chranges_b with empty ranges |
| Babel french | 13 | 3 | Also frenchb.lua, callback installation and three glue settings from token meanings |
| English and ngerman, shorthand, foreignlanguage and selectlanguage | 10 | 3 | Two locale and script pairs |
| provide=* with English and German | 11 | 3 | Also empty Latin ranges. The ngerman spelling here gave 524291, invalid ini language |
| Arabic, bidi=basic, Amiri | 23 | 3 | babel-data-bidi.lua, babel-bidi-basic.lua, Arabic mapping, direction, shaping and math callbacks, font probes |
| English and ngerman, microtype, csquotes, biblatex, hyperref, cleveref with article, scrartcl or scrreprt | 80 each | 3 | Union of the two sets, including the class font size |
| Polyglossia german, ngerman or German and English | 4 each | 3 | polyglossia.lua, language.dat.lua, token.set_char with newloader for both German variants |
| Polyglossia spanish | 3 | 3 | Same files and one loader |
| Polyglossia french | 8 | 3 | Also require, polyglossia-french.lua, polyglossia-punct.lua and punctuation on/off |
| Polyglossia russian, greek with Libertinus Serif | 7, 8 | 3 | One or two loaders plus script, feature, language and current font checks |
| Polyglossia russian, greek, arabic with Latin Modern | 3, 4, 2 | 524291 | Missing script support |
| unicode-math, Latin Modern Math by name or fontspec and Libertinus range=it | 0 | 3 | Already accepted |
| latinmodern-math.otf or a second version with Libertinus Math | 1 | 3 | fontspec.check_ot_script with the generated identifier and math |
| minted default, draft or frozencache without files | 5 | 524291 | Shell status, shellesc definition and dispatch, two pdftexcmds MD5 calls |
| minted placeholder or supplied cache | 5 | 3 | Same probes |
| luacode alone, then with directlua and luaexec | 0, 2 | 3 | Only the user assignment and print |

Shell execution is disabled. An inline Python example lacked both the
default style and highlighted text. Supplying a minimal style definition
and a stand-in at the requested digest filename under `_minted` worked
with and without frozencache. This tests cache lookup only. No highlighter
ran. Keep shell dispatch and arbitrary user Lua outside the review.

## State across pages

| State | Writer | Later reader and comparison needed |
| --- | --- | --- |
| Microtype module, catcode table and letterspace hook | Module load | TeX helpers and luaotfload. Fixed format and ordered setup |
| Ligatures by font identifier | noligatures | keepligature during shaping. Keep all assignments in order |
| Expansion, protrusion and letterspaced fonts | TeX assignments and font loader | Line breaking and shaping. Engine font comparison. Queries return to TeX immediately |
| Babel locale properties, script blocks, helpers and nohyphenation | Expanded setup | Locale mapping and line breaking. Keep exact setup in order. The basic cases install no mapping callback |
| French spacing, attributes, cached font parameters and node templates | frenchb initialization, glue setters and kerning | Punctuation callback. Compare parsed settings, cached parameters and attribute IDs. The template fields that vary are overwritten before copying |
| Bidi maps and directions | Arabic setup and bidi modules | Shaping and math callbacks. Leave refused pending review |
| Polyglossia aliases and loaded language objects | Pinned language data and newloader using count 19 and allocated IDs | Subsequent newloader calls. Compare actual IDs by name. The engine compares patterns and exceptions |
| Polyglossia punctuation IDs, space tables and attribute | Activation and deactivation | Pre-shaping filter. Ordered options determine the tables, TeX holds the selected attribute |
| Math font resources and feature tables | fontspec and luaotfload | Font probes return booleans to TeX. Existing font comparison and immutable resources |
| Shell dispatch and cache files | shellesc and external highlighting | Writes and later inputs. Keep refused |
| User globals, closures, callbacks and external effects | User Lua | Any later code. No finite inventory, keep refused |

## Adding and removing structure

In 1,000 edits with packages, 902 stops kept 1,442 pages. All matched
clean runs. Plain article stopped on all 100 control edits. The 98 missed
stops are a gap against that control. The driver still requires matching
TeX state and safe readback even when the Lua digest agrees.

| Five-page article | Stops in 100 edits | Pages checked | Edits without a stop |
| --- | ---: | ---: | --- |
| Control with amsmath | 100 | 130 | None |
| microtype | 94 | 132 | Turning off protrusion |
| microtype with tracking | 100 | 200 | None |
| Babel English and ngerman | 80 | 152 | align* and grouped or global selectlanguage |
| Babel provide=* with English and German | 80 | 152 | Same |
| Polyglossia German and English | 88 | 160 | Both forms of selectlanguage |
| Polyglossia French | 80 | 110 | Heading and footnote |
| Polyglossia Spanish | 80 | 110 | Heading and footnote |
| unicode-math by filename | 100 | 142 | None |
| Latin Modern Math with Libertinus italic range | 100 | 142 | None |
| Latin Modern Math with Libertinus bold version | 100 | 142 | None |

Use the fonts and structures on page one, then insert and remove each on
page two in turn. The common sequence is prose, bold, large, center,
a two-item list, an unnumbered heading, aligned maths, a footnote, a
two-column table and German compounds in a 106 pt box to exercise
hyphenation. Repeat to 50 pairs. The bilingual rows also switch with
`foreignlanguage` and grouped and global `selectlanguage`. The microtype
rows also insert letterspaced text, disable protrusion and locally
disable expansion. The math rows add bold symbols, a square root,
integral and sum. The control covers the common sequence only.

Tracing individual page decisions showed the later reads that matter.
For Babel with ngerman, adding an alignment left a different `@gtempa`.
Changing language with `selectlanguage` changed the auxiliary file read
at close. The inline `foreignlanguage` edits stopped. The French
Polyglossia heading and footnote left different `reserved@d` and
`reserved@c` respectively. Microtype's protrusion switch left a different
`@tempa`. At these comparisons the Lua state already agreed.

As in [N3c](N3c-cjk.md#correctness-checks), capture every page at the
instant the driver keeps the suffix, before idle work. Compare display
list hashes, links, destinations and unfollowed links against an
independent clean run from the first line with the observers removed.
Reuse the clean result only for byte-identical inputs within a case.
The ten package rows used 131 distinct inputs. Check the settled viewer
after every edit too, including full runs. There were no differences.

### Why the driver still waits

`OnlineStopIndex.isLiveAfter` already looks at the first later page
that uses each key. A write without an incoming read kills the old value.
But [record flag 1](../../tooling/tex-engine/README.md#recording) also
covers saving a local definition for restoration. The driver cannot
distinguish that save from expanding the macro. No names were exempted.

A proposed engine change would track where each definition came from.
At page entry tag the current binding as incoming. A local assignment
pushes the tag with the saved definition when TeX saves it and installs
a fresh binding. A group exit restores the saved tag with the value.
A global assignment that survives group exit discards the corresponding
saved tag. Saving and restoring alone never set the read bit. Expansion,
a meaning test, a copy, a failed lookup or any other semantic use sets
it if the binding in use carries the incoming tag. Keep the read even
if a later write replaces the value.

The page summary must distinguish passing a value through from killing
it. If a temporary override ends and the incoming value reaches page
exit unread, omit that key from the page's first-use index so the next
page can still read it. A write-only entry here would hide that read
and could keep a wrong page. Initially keep the conservative read for
any incoming binding still on the save stack at shipout, or when its
origin is unknown. Removing that restriction needs dependencies through
saved slots across pages and checkpoints, including restoration after
a resume. Preserve the existing boundary and final state comparisons.

To test this, generate nested local and global assignments with repeated
writes at one group level, undefined names, and page breaks before and
after restoration. Vary the entering definition in paired runs. Require
a dependency when its restored meaning controls text or a conditional,
even a page later. Expect reuse when only the temporary value is read
and a permanent overwrite precedes the next use. Compare the index
with an explicit binding stack, then compare every newly retained page,
link and destination against a clean run, including after resume.
Repeat the prose controls and book replays. This proposal has no
measured stop gain yet.

## Paper edits

Both papers stopped on all 100 changes and checked 1,040 retained pages
each, with no difference at the stop or after settlement. Change one
letter in each of ten places and restore it after each edit. Repeat the
sequence five times. The targets are the long section title, list item,
footnote, theorem, aligned formula, long caption, table cell, TikZ node,
prose by a cross-reference and appendix text. The short titles and
bibliography database stay fixed. Each paper used 11 separate clean
inputs with the same comparison as the structural runs.

## Typing in the papers

Both papers and their controls have 21 pages after BibTeX and the
contents settle. Each has 15 experiments with prose, a list, a footnote,
a theorem, aligned maths, a table and caption, a TikZ drawing, inline
code, cross-references and a citation, followed by references and an
appendix. All use amsmath, amsthm, booktabs, TikZ, listings, hyperref
and cleveref. The German version adds English and ngerman with Babel,
microtype and csquotes. Its control uses plain words instead of the
quotation and language commands. The maths version adds fontspec and
unicode-math with Latin Modern Math by filename and Libertinus Math for
the italic range. Its control uses the default maths fonts.

| Paper | First page, ms | After open / peak MiB | Repaints | Median / p95, ms | Stops |
| --- | ---: | ---: | ---: | ---: | ---: |
| German control | 1,869 | 587 / 648 | 100 | 35 / 40 | 100 |
| German | 1,920 | 601 / 655 | 100 | 45 / 51 | 100 |
| Maths control | 1,782 | 599 / 650 | 100 | 32 / 35 | 100 |
| Maths | 4,458 | 766 / 806 | 100 | 39 / 42 | 100 |

Node 26.15.1, one process per paper on a shared machine. Time the first
preview containing page one from the initial compile with the tools
already loaded. Prepare the paragraph in experiment eight, then insert
100 consecutive characters with pages 10 and 11 in view. Count only
events carrying a page in view. Time from update to that event and
cancel after preview and stop or 350 ms after preview. Memory is process
RSS after opening and the process high-water mark. These single runs
measure driver delivery, excluding viewer rendering. Other jobs could
run alongside them. The largest observed cost was opening the maths
paper, about 2.7 seconds longer than its control.

To time the digest, bracket the protected publication call with two
parser notifications in a separate draft run from the first line, with
no generated contents or bibliography yet. The 19 shipouts took 0.42 ms
inside publication in 2,992 ms for German (0.014%), 0.41 ms in 4,933 ms
for maths (0.008%) and 1.52 ms in 3,371 ms for a German variant with
Polyglossia in place of Babel and microtype (0.045%). This includes the
host callback for the digest and excludes policy checks at load time.

## Regression checks

Run `node packages/compiler-tex/test/prove-driver.ts ENGINE TEXLIVE lua`
for the full-bundle Lua cases and substitute `cjk` for the N3c checks.
The small unit bundle uses a stand-in for the loaded language map and
attribute. The policy tests also cover extra statements, malformed
operands, ordered ligature assignments and a loader after restoration.

The N3c fixed cases matched. Both horizontal classes stopped four
times in the structure test, kept two pages in the paper and stopped
three times in the parameter test. Listings retained five Chinese and
four Japanese pages. The vertical class, ruby and the two directional
boxes did not stop. No differences were reported.

The three [book sequences](N3b-live-edits.md#checks) reproduced the
[N3c decisions](N3c-cjk.md#three-book-replay) at every one of the
1,665 updates, with the same cancellation deadlines. The replay after
the wider review also matched every N3c decision and all page counts.

| Book | N3b stops | N3c stops | N3d stops | Pages checked on idle |
| --- | ---: | ---: | ---: | ---: |
| FPGA | 450 | 450 | 450 | 2,384 |
| HoTT | 496 | 496 | 496 | 5,170 |
| Thesis | 509 | 507 | 507 | 1,768 |

All 9,322 pages matched. The thesis still misses two stops relative
to N3b. At formula edits 510 and 519 (zero-based), the next update
cancelled the run after 375 and 374 ms while key 333314 was still
live. The first previews took 71 and 70 ms respectively.
