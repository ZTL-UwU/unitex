# Lua admitted for a preview stop

`review.json` is the list for the pinned TeX Live, format and engine. A hash is
SHA-256 over exactly the bytes the parser got. File names alone, package names,
and names chosen by Lua are never evidence. Changes to these inputs need a new
review. A refusal leaves the program alone and rules out a stop, including if
the load failed. The same applies to unrecognised kinds and caller chains.

| Entries                                                   | What they cover and why                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| buffer, register                                          | Startup, including the format's undumped bytecode. Fixed by the build.                                                                                                                                                                                                                                                                                                            |
| files under unitex                                        | The driver hook chooses draft output and installs the page writer. The writer walks the shipped list and reads fonts for that list. Compare only runs in the same mode.                                                                                                                                                                                                           |
| ltluatex, lualatexquotejobname, expl3, l3backend, lua-uni | Job name quoting, function and callback allocation, kernel calls and Unicode transforms. The job, format, time and module initialization are fixed. Scanned arguments are consumed by TeX. The Unicode data and lookups are functions of the pinned files. The callback declarations include error hooks but these packages install no handler that feeds error text into a page. |
| luaotfload, fontloader, lualibs, fontspec, lualatex-math  | Font selection, shaping, feature and glyph tables. Shaping operates on current nodes and font data. Caches memoize the pinned resources. Require identical setup code, immutable resources and the engine's font comparison. Only exact generated files are allowed back through the file loader, including the seven compiled font caches.                                       |
| pdftexcmds                                                | String and byte conversions return to TeX immediately. The unescape helper selects the same token register each time and writes its result there. Only these conversions can differ without changing the digest. File queries depend on tracked inputs and writes.                                                                                                                |
| PGF, pgfplots, prepcontour                                | Plot construction accumulates Lua tables, so compare the complete sequence including numeric points. Only the reviewed plotting commands and exact code for these examples are listed. Changing a plot can prevent a stop for the whole run.                                                                                                                                      |
| direct, plots                                             | Exact expanded commands for kernel and package startup, primitives and queries, callbacks, font checks, the job hooks and plots. The variable forms in policy.ts allow only quoted conversion arguments, simple file names, numeric plot data and the actual main path encoded as bytes. No general Lua expression or nested program.                                             |

The two back-reference queries in pdftexcmds are pinned as exact direct
calls. `filesize` returns the size from a stat and `filemdfivesum` opens,
reads and closes the file. Both return text directly to TeX. The engine
records the `.brf` path in the bibliography and at close, so a different
prefix of writes to that file prevents a stop. Neither query retains the
result in Lua. The only variable file date queries are for an SVG at the
project root or a PDF in `images/`. These use the same stat hook and a fixed
clock. In particular, the log and PDF written by the job are outside this
rule.

The font loader serializes data into table constructors. At the two reviewed
database sites and the font cache loader we check the generated bytes as well
as the calling file and line. Only the final decimal time in a font table is
variable. This includes the Latin Modern Roman 8 Bold table used before
the thesis has its references. The formatters in lualibs compile templates,
then dump and reload functions. Check both the wrapper and the template generator. A tail call
loses the second frame, so require an exact reviewed binary there. The Unicode
table loader also requires its exact binary. No generator is approved on the
strength of a wrapper alone.

None of these paths needs a last-error read to decide output. Unknown Lua,
including changed package code, user programs, deferred code, virtual font
programs and the CJK stack, forces a full run. The engine independently blocks
Lua image and font inclusion. A digest of the loads cannot certify arbitrary
mutable Lua tables. A package that carries document state between pages needs
its own comparison before it can be added.
