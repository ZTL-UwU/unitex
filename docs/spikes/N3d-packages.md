# N3d. Early stops with LaTeX packages

The first survey found no new engine risk on a successful run. The
driver already accepts some maths documents. The main gaps are package
initialization, font queries and the state of the language loaders.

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
| French spacing, attributes, cached font parameters and node templates | frenchb initialization, glue setters and kerning | Punctuation callback. Token meanings and the cache are absent from the command text. Leave refused |
| Bidi maps and directions | Arabic setup and bidi modules | Shaping and math callbacks. Leave refused pending review |
| Polyglossia aliases and loaded language objects | Pinned language data and newloader using count 19 and allocated IDs | Subsequent newloader calls. Compare actual IDs by name. The engine compares patterns and exceptions |
| Polyglossia punctuation IDs, space tables and attribute | Activation and deactivation | Pre-shaping filter. Ordered options determine the tables, TeX holds the selected attribute |
| Math font resources and feature tables | fontspec and luaotfload | Font probes return booleans to TeX. Existing font comparison and immutable resources |
| Shell dispatch and cache files | shellesc and external highlighting | Writes and later inputs. Keep refused |
| User globals, closures, callbacks and external effects | User Lua | Any later code. No finite inventory, keep refused |
