# Lua admitted for a preview stop

`review.json`, `cjk.json` and `packages.json` list the pinned TeX Live, format and engine inputs. A hash is
SHA-256 over exactly the bytes the parser got. File names alone, package names,
and names chosen by Lua are never evidence. Changes to these inputs need a new
review. A refusal leaves the program alone and rules out a stop, including if
the load failed. The same applies to unrecognised kinds and caller chains.

| Entries                                                   | What they cover and why                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| buffer, register                                          | Startup, including the format's undumped bytecode. Fixed by the build.                                                                                                                                                                                                                                                                                                            |
| files under unitex                                        | The driver hook chooses draft output and installs the page writer. The writer walks the shipped list and reads fonts for that list. It also keeps the lists of saved boxes, see below. Compare only runs in the same mode.                                                                                                                                                        |
| ltluatex, lualatexquotejobname, expl3, l3backend, lua-uni | Job name quoting, function and callback allocation, kernel calls and Unicode transforms. The job, format, time and module initialization are fixed. Scanned arguments are consumed by TeX. The Unicode data and lookups are functions of the pinned files. The callback declarations include error hooks but these packages install no handler that feeds error text into a page. |
| luaotfload, fontloader, lualibs, fontspec, lualatex-math  | Font selection, shaping, feature and glyph tables. Shaping operates on current nodes and font data. Caches memoize the pinned resources. Require identical setup code, immutable resources and the engine's font comparison. Only exact generated files are allowed back through the file loader, including the seven compiled font caches.                                       |
| pdftexcmds                                                | String and byte conversions return to TeX immediately. The unescape helper selects the same token register each time and writes its result there. The ordered digest omits these conversions. File queries depend on tracked inputs and writes.                                                                                                                                   |
| PGF, pgfplots, prepcontour                                | Plot construction accumulates Lua tables, so compare the complete sequence including numeric points. Only the reviewed plotting commands and exact code for these examples are listed. Changing a plot can prevent a stop for the whole run.                                                                                                                                      |
| direct, plots                                             | Exact expanded commands for kernel and package startup, primitives and queries, callbacks, font checks, the job hooks and plots. The variable forms in policy.ts allow only quoted conversion arguments, simple file names, numeric plot data, the CJK and font forms below and the actual main path encoded as bytes. No general Lua expression or nested program.               |

`page-list.lua` and `page-list-drawings.lua` start before the document class, to
see every saved box. These tables outlast a page:

- `forms` has the lists of saved boxes. A page that uses one asks LuaTeX about it
  with `tex.host_form` and `tex.host_form_state`, also inside of another box or
  a mask. This puts the box's content, attributes, resources and size, and
  whether it is still as it was saved, into the engine's record of the page.
- `font_cache`, `descriptor_cache` and `vf_base_ids` say what a font number
  stands for. LuaTeX never gives a number again, and the record compares fonts.
- The count of pages, the chosen paragraph and the formats for `string.pack` are
  not in a list, or the same for each page of this number.

Everything else is read from LuaTeX when the page is made, with `tex.host_image`,
`tex.host_macro`, `tex.host_page` and `tex.host_color`. The record has what they
read. An image is only a file name there, so [pages.ts](../pages.ts) compares
the file itself. [N5](../../../../docs/spikes/N5-drawings.md#what-stays-from-one-page-to-the-next)
has the whole table.

Each engine has its own format, with the Unicode tables of `lua-uni-algos` in
another order, because their generator goes through a Lua table with `next`. For
0.4.0, all eight modules of `lua-uni-algos` were loaded with both engines and compared
with sorted keys: all values and all functions with their upvalues are the same. In
the register that holds the module, only the order and the debug line numbers differ.
For 0.5.0 the data of that register were compared, and
[all 472,113 values are the same](../../../../docs/spikes/N3e-plain-text.md#build-and-release).

The two back-reference queries in pdftexcmds are pinned as exact direct
calls. `filesize` returns the size from a stat and `filemdfivesum` opens,
reads and closes the file. Both return text directly to TeX. The engine
records the `.brf` path in the bibliography and at close, so a different
prefix of writes to that file prevents a stop. Neither query retains the
result in Lua. The only variable file date queries are for an SVG at the
project root or a PDF in `images/`. These use the same stat hook and a fixed
clock. In particular, the log and PDF written by the job are outside this
rule.

Before reading the project, `start.lua` asks the font loader for the data
of Latin Modern Roman at 8 points by its absolute TeX Live path. This fills
the same cache as its first use, without defining a font. Only the compiled
cache stays on disk, as for the other sizes. The call runs with the pinned
loader and font, before any project code can change either.

The font loader serializes data into table constructors. The database
loader and saver and the font cache writer must match the reviewed call
sites, including their caller. Keep the exact hash of the fixed TeX Live
database. For generated text, a bounded reader accepts only a return of
one table of constants. It reads quoted strings, numbers, booleans, nil,
nested tables and constant or plain keys. It rejects expressions, other
names, comments, trailing code and binary chunks. Hash the complete data
except the decimal value of the top-level font cache clock. Nested times
and all database fields still count. The separately loaded binary caches
remain pinned. The additional fontspec forms are the exact Latin script
probe and the two small-cap feature probes for the Latin and default
scripts. They query the current font and return a boolean to TeX.

The formatters in lualibs compile templates,
then dump and reload functions. Check both the wrapper and the template generator. A tail call
loses the second frame, so require an exact reviewed binary there. The Unicode
table loader also requires its exact binary. No generator is approved on the
strength of a wrapper alone.

None of these paths needs a last-error read to decide output. Unknown Lua,
including changed package code, user programs, deferred code, virtual font
programs and unreviewed CJK extensions, forces a full run. The engine independently blocks
Lua image and font inclusion. A digest of the loads cannot certify arbitrary
mutable Lua tables. A package that carries document state between pages needs
its own comparison before it can be added.

## Registered commands and state across pages

Checking compiled chunks alone misses calls to an existing Lua function.
This is the inventory for the pinned files, the expanded kernel and PGF
registrations, and the format. Recheck the assignments to the function
table, aliases of `token.set_lua`, and registrations through luatexbase
when updating them.

| Registered commands                                                                                                                                                                            | What survives the call                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expl3 `__intarray_gset_count:Nw`, `__intarray_gset:wF`, `__intarray_gset:w`, `intarray_gzero:N`, `__intarray_gset_range:w`                                                                     | The size and integer slots of the selected table. Compare **l3intarray**. The marker `__intarray:w`, `intarray_count:N`, `__intarray_item:wF`, `__intarray_item:w`, `__intarray_to_clist:Nn` and `__intarray_range_to_clist:w` only report, read or return tokens. Looking up a missing ID creates the same empty table as its next lookup would. |
| `__pdf_object_record:nN` and `__pdf_object_record:nnN`                                                                                                                                         | Object numbers by name or by name and index. Compare **l3pdf**, including the presence of indexed rows. `__pdf_object_retrieve:n`, `__pdf_object_retrieve:nn` and `ltx.pdf.object_id` only read these tables.                                                                                                                                     |
| `__lua_load_module_p:n`, `__kernel_codepoint_data:wn`, `__codepoint_nfd:w`                                                                                                                     | Module initialization and Unicode lookups. The policy checks each load. Already loaded modules and the Unicode data come from the format and the reviewed sequence. The data dump callback runs only when building the format.                                                                                                                    |
| `tex_strcmp:D`, `tex_Ucharcat:D`, `tex_filesize:D`, `tex_mdfivesum:D`, `tex_filemoddate:D`, `tex_filedump:D`, `__cs_macro_{prefix,parameter,replacement}_spec:N`, `__token_if_primitive_lua:N` | Results go straight to TeX. File queries use the watched filesystem. No retained arguments.                                                                                                                                                                                                                                                       |
| `__sys_shell_now:e`, `__sys_shell_shipout:e`, `__sys_elapsedtime:`                                                                                                                             | Shell execution is disabled, including in the deferred node. The epoch is set during fixed-clock initialization.                                                                                                                                                                                                                                  |
| Kernel raw character slot, pre-shipout dispatcher, PGF `pgfsys@strcmp`                                                                                                                         | Emit a glyph in the current font, dispatch the current box, or return a comparison to TeX. Only fixed tokens and functions are captured.                                                                                                                                                                                                          |

| Callback group                                                                                                       | Persistent state and comparison                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ltluatex dispatchers and allocation, job name, `input_level_string`                                                  | Handler lists come from checked registrations. The function allocator writes a TeX count. Job name is fixed and tracing writes only diagnostics.                                                                                                                                                                        |
| luaotfload `define_font`, `patch_font`, `patch_font_unsafe`, file finders and glyph streams                          | Font IDs, name resolution, stream caches, metrics, script, feature and dimension adjustments depend on the font requests and pinned resources. Compare the font rows and serialized data.                                                                                                                               |
| luaotfload node and HarfBuzz processors, letter spacing and colour handlers on line breaking, packing and math lists | Operate on the current list and font. Feature activation installs handlers as part of font setup. The backend colour and transparency callbacks overwrite their argument slots before use. Glyph info reads the current glyph. HarfBuzz Unicode finalization and temporary file cleanup run at file finish and wrap-up. |
| Driver paragraph, form and shipout observers                                                                         | The selected paragraph tag belongs to cursor preparation. Physical page numbers and lists come from the host. Saved resources are covered by the engine record. The state observer below only reports digests.                                                                                                          |

### Comparing named states

The pinned format requires expl3 before it opens the project. The engine
does not expose closure upvalues. For this one load the driver checks the
original SHA-256, inserts local observation calls after the reviewed writes,
and checks the instrumented SHA-256 at the parser. It then removes the
override. Documents see the original TeX Live file. Neither source nor
format on disk changes. A different kernel cannot authorize a stop.

`states.lua` keeps named digest functions in the checkpointed Lua VM.
For each changed array it hashes its ID, size and contents through the
highest written position. The rest is fixed format data or zero-filled
growth. This avoids scanning seven 65,536-element regex buffers per page.
The PDF digest includes a tag for each kind of record and uses sorted
fixed-length hashes so table iteration order cannot change the result.

At shipout the observer publishes the aggregate SHA-256 if dirty. It uses
the engine's authenticated parser callback to pass a Lua comment containing
only hex digits. No function is executed. Only the pinned observer and load
wrapper at the reviewed lines can send it. The first subsequent mutation
sends a dirty marker immediately, including during the remainder of the
shipping command. No join is possible until a fresh digest arrives. This
also covers an absent first callback. Invalid indices or digest failures
refuse reuse. The host restores the last digest or dirty marker with the
checkpoint. A new named state must register its digest and mark every write.

The lists of saved boxes in `forms` of `page-list-drawings.lua` are such state
too, but have no digest here. The engine's record covers them. A page that uses a
box asks LuaTeX about it with `tex.host_form_state`, which is a read of the box:
its content, attributes, resources and size, and whether it is as it was saved.
If the box differs in the present run, the old page cannot be kept. A box that no
later page uses may differ.

### LuaTeX-ja and ctex

`cjk.json` extends the same policy for the pinned CJK modules, JFMs and
expanded calls. It pins even the slot numbers in function registrations.
The pinned fontspec Han script probe reads the selected font and sets
a TeX switch. The three family searches scan arguments and use the observed tables.
The math-font setter accepts a decimal font number only for the three
reviewed size slots and one or two decimal digits for the family. The stack observer compares the resulting slot.
The ordered digest includes the character ranges, toggles, initial math
letters, spacing rules, font setup and callback installations. A new
range, a new JFM or an unknown registration can therefore prevent a stop.
The font loader and LuaTeX-ja both serialize constant tables. The latter
writer runs at line 278 in `ltj-base.lua`. Require both frames and keep
all fields, including modification times. Hexadecimal fractions with binary
exponents and escaped line feeds occur in these files. A compiled program
loaded back from disk still needs its own authorization.

Four modules have internal writers. During the synchronous module loads
inside LuaTeX-ja initialization, the preceding pinned file selects the
next override. `cjk.ts` checks the input hash and adds observation calls
on the specified lines. The parser removes the override on its next load
and checks the result against the ordinary file list. A step ending or a restore discards
any pending override. Starting again before the package repeats the
selection. No package file on disk changes.

- The stack observer compares each group's initial dictionary and the
  values of all slots assigned since the first observation. A group copy
  inherits its parent's initial digest and changed keys. Global writes
  touch every level, including levels visible through a box marker.
  Glue slots include stretch and shrink orders. Both registered skip
  scanners reach this writer. A group that ends can leave a dictionary
  behind, so a stop may wait until the next group replaces it.
- The direction observer checks horizontal page direction and refuses
  pending copies and splits. The registered global definitions reset also
  writes the saved value. The first snapshot wraps that function in one
  of the two reviewed slots. An unexpected slot rules out a stop.
  Vertical setup probes also run in horizontal
  documents. The glyph callback refuses actual vertical Japanese glyphs.
- Font observers track the metric size indices and their font assignments,
  in-progress selections, encoding and family membership and negative
  lookups. Some keys are iterated to emit TeX, so even iteration order
  counts. Alternate font maps are outside the review.
- Ruby and Korean modules remain unreviewed. The engine also refuses a
  whatsit whose value is a Lua object. See the [survey and state
  inventory](../../../../docs/spikes/N3c-cjk.md) for the package writers.

The last-box hook works on the current nest. It can insert a direction
marker on an alignment row, unwrap a box and replace the list tail, or
free and clear a marker's saved list. The engine compares the resulting
nodes, including marker values and boxes. No pointer from this operation
is saved in Lua for later use. The character commands' reset of
`globaldefs` changes a TeX parameter. The plot catcode table number
stays in the ordered digest.

### Repeated commands in the body

A command can leave the ordered history only if every persistent result
is accounted for elsewhere. The policy still authenticates each load.

- The last-box hook and the reset above affect only TeX. The four literal
  list direction setters change marker attributes, list links and the
  current nest in TeX. The direction observer invalidates on entry and
  checks page direction. The pool supplies fresh node copies. The setters
  keep no pending operation, and vertical glyphs still prevent a stop.
- The two family searches that can cache a miss invalidate the Latin or
  Japanese family observer on insertion. The declared-family search
  enumerates the observed encodings. The search results and the four
  numeric listing queries go back into TeX as tokens or text, where
  the input stack and subsequent TeX records cover their effects.
- The math-font setter goes through the same stack writer as parameters.
  It writes the family and size slot, including all levels for a global
  assignment. Group counters and the box stack marker belong to TeX.
  A different surviving assignment therefore still prevents a stop.
- The only reviewed writers of `luatexja.isglobal` assign the literal
  global or empty string in the core parameter commands. The checkpoint
  preserves the last assignment separately, distinguishing an unset
  value from both strings. The stack and glue setters use it to choose
  which levels to update. The baseline shift commands pass it to TeX
  attribute assignments, and the global prefix printer emits a TeX
  token. Earlier effects survive in the observed stack or TeX record
  even after another assignment replaces the flag. The parser sees
  each assignment directly, including after the shipout callback.

The two definitions from `lltjp-listings` are pinned by hash, including
the character threshold. The input callback builds a fresh string from
one line, the current catcodes and a TeX count. It keeps no line buffer.
The patched flag starts unset. Insert adds the callback only when unset,
and remove clears it only when set. The digest includes each call, even
a repeated insert. Matching histories therefore agree on the flag and
callback order at a page boundary inside a listing. Parameter queries
accept only four names and a decimal argument. The answers come from
the character ranges and observed parameter stack.

### Languages and fonts

[The package survey](../../../../docs/spikes/N3d-packages.md) lists the
loads and the state that survives. In `packages.json`, `files` pins the
modules, `direct` keeps setup in order, `queries` returns answers to TeX
and `modules` pairs two exact loader commands with original sources.
The parser must receive the separately pinned instrumented bytes.

- Microtype tests dimensions, integers and string equality. No operand
  can contain a bracket, so it cannot close a Lua long string. The
  OpenType check, glyph lookups and letterspacing specification read the
  current font. TeX receives the result and makes any font assignments.
  The numeric spacing form accepts an empty feature list only. Keep
  `noligatures` in order because it appends to the table read by the
  letterspacing hook. Its two arguments fix both the key and the value.
- The math script query accepts a generated TU family identifier, a
  decimal size and the math script. Script checks for Greek and Cyrillic remain
  pinned. Language and small-cap probes admit a font identifier or
  the scratch font, a three-letter tag or default, and one of Latin,
  Greek or Cyrillic. They return a boolean or tokens. The font location
  order and Libertinus kerning feature are exact ordered registrations.
  Two lualibs hashes pin the source and dump of the unused-lookup
  diagnostic at the existing formatter sites.
- Babel's basic setup initializes functions, script data and locale
  records. Keep each expanded assignment in order. All three locale
  writes must use the same decimal index. Only Latin, Cyrillic and Greek
  script assignments match. Empty range calls return immediately.
  Turkish input conversion adds and removes a line-local byte converter
  through luatexbase. Both calls stay ordered. Ordinary language
  switches change TeX state. The engine compares patterns and exceptions.
- Polyglossia loads pinned language data. The alias map is fixed, but
  the language IDs also depend on TeX's allocation counter. Read the
  public name-to-language map at every shipout and compare the IDs.
  The global character definition must name the same language as the
  loader. Latin uses the same punctuation infrastructure as French.
  The French punctuation module allocates an attribute, also compared
  by number. Its ordered calls select a fixed set of spacing rules and
  assign the attribute in TeX. The pre-shaping filter reads that
  attribute, the rules and the current font. It processes the current
  list only.
- The host invalidates the last snapshot at each reviewed loader call
  and Polyglossia module load, including cache hits after restoring a
  checkpoint. A call after shipout therefore delays reuse until the
  next snapshot. The observer reuses the digest of the other tables
  while they are clean. A failed read disables reuse.

Two synchronous loads use the same line insertion and one-load override
as the CJK modules. The original files remain visible to the document.

- French Babel reads three glue definitions from TeX. Invalidate on
  entry to the glue parser and on insertion into the font cache.
  Compare the resulting spacing table, language number, three attribute
  numbers, penalty and each cached font's space, stretch and shrink.
  Each copy of the glyph template gets its character, font and attributes
  before copying. The penalty gets fresh attributes too. The euphonic
  callback only changes penalties on the current list.
- LuaVlna keeps a partial initial across visits to the pre-linebreak
  filter. Observe both reset and append, and include the randomly
  assigned skip attribute. Refuse a second initialization that would
  reuse the module and replace that attribute. The reviewed single-letter,
  compound and hyphen settings have literal numeric language IDs and
  fixed arguments, so the language-name lookup is bypassed. Keep their
  order. The hyphen callback reads these settings and edits the current
  list. Case and alphabet caches depend only on Unicode data.
