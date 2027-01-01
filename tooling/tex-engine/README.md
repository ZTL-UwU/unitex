# Our TeX engine for browsers

`build.sh` makes unitex's own engine: LuaHBTeX from TeX Live 2026 as WebAssembly, with our changes. It can go back to any earlier point of a run, and says what each page read and changed, so that a host can stop early after an edit. The web app offers it as _unitex TeX_, and this recipe builds the next version of the package. The name of its files leaves room for other engines, such as pdfTeX.

    sh tooling/tex-engine/build.sh <empty folder outside the repository>

It needs Linux on x86-64, Docker, curl, patch, tar with xz and the checksum programs of coreutils, about 5 GB with the container, and 5 to 20 minutes. It needs no TeX installation. The files are then in `out/`:

| File                              | Is                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `luatex.wasm`, `luatex.mjs`       | The engine and its script                                                         |
| `tex-engine-<version>.tgz`        | Both as the package `@unitex/tex-engine`, with what a host needs and the licences |
| `tex-engine-<version>-source.tar` | Everything it was built from. Whoever passes the engine on has to offer this too  |
| `lualatex.fmt`                    | The format of LuaLaTeX, only with [`TEXLIVE_BUNDLE`](#format-and-inputs) set      |

## The same bytes everywhere

The source of TeX Live and the container are pinned by checksum. Everything is downloaded first, and the engine is then compiled without network. `build.sh` ends with an error if the result differs from `checksums.txt`. The workflow [TeX engine](../../.github/workflows/tex-engine.yml) runs it for each pull request that changes this folder.

After a change, run it, look at what changed, and put the checksums that it prints into `checksums.txt`. Raise `version` in `build.sh` too. If `luatex.wasm` changed, make the format again as well, because it works only with the engine that made it, and put its checksum into `format-checksum.txt`.

If the script that Emscripten writes changed, `mark-glue.mjs` stops and names its new checksum. Look for new ways in which it writes to the engine's memory before you put that in.

## From the published source

`tex-engine-<version>-source.tar` contains this folder as `recipe/`, TeX Live's source beside it and the reader of our TeX Live files in `texlive/`. Then only the container is downloaded:

    tar -xf tex-engine-<version>-source.tar && cd tex-engine-<version>-source
    TEXLIVE_SOURCE=texlive-20260301-source.tar.xz sh recipe/build.sh <empty folder>

## Publishing

Run the workflow _TeX engine_ on `main` by hand with _publish_ on. It builds the engine once more and puts both archives into a release of the repository.

## Files

| File                                     | Does                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `luatex.patch`, `record.h`               | Our changes to LuaTeX: it returns to its host between two commands and goes on later, the host can stop it, and it reports pages, links, writes and what each page read. GPL 2 or later, like LuaTeX. The engine as a whole is under the GPL 3 or later, because of MetaPost's library |
| `bridge.c`, `tick.c`                     | How LuaTeX calls its host                                                                                                                                                                                                                                                              |
| `engine.sh`, `marks.sh`, `pack.sh`       | The steps inside the container                                                                                                                                                                                                                                                         |
| `start-again.mjs`                        | Changes to the script that Emscripten writes                                                                                                                                                                                                                                           |
| `marks.py`, `mark-glue.mjs`              | Mark each block of memory that the engine or its script writes to                                                                                                                                                                                                                      |
| `protocol.mjs`, `sources.mjs`            | The host's side: events, waits and reading sources line by line                                                                                                                                                                                                                        |
| `tex/`                                   | Lua code that writes what a page draws as a list. The three `page-list` files come from realtime-tex, under the MIT licence. Each says what we changed. `page-list-drawings.lua` is ours, under the same licence                                                                       |
| `texlive.mjs`, `format.mjs`              | Start the engine with our TeX Live files, and dump the format of LuaLaTeX                                                                                                                                                                                                              |
| `notices.mjs`, `licences/`, `package.md` | The licences and the README of the package                                                                                                                                                                                                                                             |
| `test/`                                  | [Tests](#tests)                                                                                                                                                                                                                                                                        |

What the engine costs and how it was tested is in the report on [N1](../../docs/spikes/N1-engine-build.md).

## Independent of other engines

Nothing here may need the app's other LaTeX engines, their packages or their recipes. [The test](../tex-engine.test.ts) reads every file for that. Only the reader of our TeX Live files comes from another folder, [lookup.mjs](../texlive/lookup.mjs), and the bytes of a page list are read by [compiler-api](../../packages/compiler-api/src/display-list/format.ts).

## Tests

`build.sh` runs these. CI does too, except for `article.mjs`, which needs TeX Live and runs only with `TEXLIVE_BUNDLE` set:

| File                     | Tests                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `run.mjs`                | The engine without its adapter: waits, ticks, a stop in a loop, a second run in the same instance         |
| `smoke.mjs`              | Small TeX jobs: positions in sources, restores, links, writes, what a page reads, and when a run may stop |
| `bindings.mjs`           | Assignment targets, temporary bindings and later reads, with 24 programs resumed inside nested groups     |
| `lists.mjs`, `lists.lua` | Page and paragraph lists of boxes with every kind of node, against `expected/lists.txt`                   |
| `drawings.mjs`           | Pictures over two runs: a later page is the same after an early edit, or its record says that it is not   |
| `saved.mjs`              | Whatsits, hyphenation and link actions that a later page reads, over two runs                             |
| `lua.mjs`, `article.mjs` | Lua loads, generators, checkpointed refusal, cleanup, errors and PDF inclusion                            |
| `marks.py`, `bulk.mjs`   | That no write to memory is missed                                                                         |

To check all 2,048 combinations run `node tooling/tex-engine/test/bindings.mjs "$OUT" 2048`. Each program takes a checkpoint, replaces both local bindings on another branch, then resumes the original branch. Compare bits 1 and 2 on every page against a separate stack of binding identities.

The rest need the format and three books, which are not in the repository. Use absolute paths. `OUT` is the `out` folder of a build and `FIXTURES` a folder with `<book>.bin` and `<book>.json`, which `prepare.mjs` collects from a trusted project. `BOOK` is `fpga`, `howell` or `hott`.

```sh
T=tooling/tex-engine/test
node "$T/prepare.mjs" "$OUT" "$FIXTURES" "$TEXLIVE_BUNDLE" "$BOOK" "$PROJECT"
# Every page list, link, destination and file of the book, against expected/.
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK"
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK" draft
node "$T/compare.mjs" "$OUT" "$BOOK"
# The tag of a chosen paragraph, and restores at random places.
node "$T/tag.mjs" "$OUT" "$FIXTURES" "$BOOK"
node "$T/restore.mjs" "$OUT" "$FIXTURES" "$BOOK" 334
node "$T/browser.mjs" "$OUT" "$FIXTURES" chromium "$BOOK" restore 16 48
# How long the marks take, without and with the record.
node "$T/browser.mjs" "$OUT" "$FIXTURES" chromium "$BOOK" speed 2
```

`expected/<book>.txt` has the digest of the input and a line for each page and file. After a wanted change, copy the new `OUT/<book>.txt` there. To compare two engines instead, give `compare.mjs` the `out` folder of the other one after its own `node.mjs` run as a third argument.

`save.mjs` writes the lists, the PDF and the fonts of one document into a folder. The viewer's recordings come from it, see [record-engine.ts](../../packages/preview/samples/drawn/record-engine.ts).

`edit.mjs` and `stops.mjs` measure where a run may stop after an edit. [The report](../../docs/spikes/N1-engine-build.md#checking-early-stops) says how. `sample2.mjs` makes a second set of edits.

## Engine contract

What a host has to know to run the engine, keep checkpoints and reuse old pages.

### Format and inputs

The LaTeX format belongs to the engine that made it, so this engine needs its own. [format.mjs](format.mjs) dumps it from a folder with our TeX Live files, which holds `version` and the objects that it names. It reads only the files of TeX there, not the format of another engine. Set `TEXLIVE_BUNDLE` to that folder when running `build.sh` to make `out/lualatex.fmt` and compare it with `format-checksum.txt`. To repeat just that step, from the repository root, with absolute paths:

    node tooling/tex-engine/format.mjs "$OUT" "$TEXLIVE_BUNDLE"
    (cd "$OUT" && sha256sum -c "$OLDPWD/tooling/tex-engine/format-checksum.txt")

The engine runs `lualatex.ini` under the job name `lualatex`, with a fixed clock, and writes format ID `0x55580103`. Mount the new bytes **and size** at `/texmf-dist/web2c/lualatex.fmt`. Leave the shared TeX Live files alone. Key caches by both Wasm and format digests. The format is not in the package. With a folder as a third argument, `format.mjs` writes it there under its hash. That is how [a server gets it](../../docs/SELF_HOSTING.md#the-format-of-unitex-tex).

Create the synchronous module from `luatex.mjs` with an `instantiateWasm` callback for `luatex.wasm`, mount files, then call `attach(m, options)` from [protocol.mjs](protocol.mjs). See [texlive.mjs](texlive.mjs) and [test/book.mjs](test/book.mjs) for the mounting order. Load `tex/page-list.lua` before the document class, because it has to see every box that `\saveboxresource` saves: a page that uses one from before comes from the PDF. Load `tex/pages.lua` once at the LaTeX `begindocument/end` hook. Together they need all five files of [tex/](tex), so TeX has to find those too. Use a trusted loader and protected paths in a product host. The local test harness takes trusted books only.

`sources` maps canonical, absolute FS paths to `source(bytes)` from [sources.mjs](sources.mjs). Keep those bytes immutable. The engine's line reader requests one physical line by descriptor and copies it into TeX's buffer without libc read-ahead. File callbacks and unregistered inputs retain LuaTeX's normal readers. Register each editable input before starting. Change versions only when restoring. Keep the mounted bytes consistent for other readers. LF, CRLF, bare CR, an empty file and an unterminated last line are supported. An overlong line (including the space TeX needs after it), a `\read` from a registered file, or saving an open registered stream outside this reader is refused. This includes an unconsumed `\openin` stream. Do not rebase Lua readers, pseudo-files or unregistered reads.

`onLine(path, line)` sees a one-based line after copying it. Return true to request a line wait. The saved position is the count of complete lines already delivered, with the next column always zero. The actual unread tail, including any expansion, is in TeX memory. A saved position moves only if all the consumed bytes agree, or if the entire last delivered line and suffix still agree at a line boundary. Otherwise restart earlier. A successful move updates `line` or the suspended parent's `line_stack` through `_host_move(fd, delta)`. Matching positions alone cannot authorize reusing a suffix.

### Drawings in page lists

A page list has the PDF operators of the page as the document wrote them, and next to them what the names in them stand for. [format.ts](../../packages/compiler-api/src/display-list/format.ts) describes the records. A list never refers to an object of the PDF or to another page, so it means the same in every run, and a host can take pages from different runs.

LuaTeX tells Lua too little for this, so `tex` has six more functions. They are for `tex/`, not for documents:

- `tex.host_form(f)` calls `f` with each saved box while its nodes are still there, with its index, box, type, margin, attributes and resources. `f` may only look. An error in it is dropped, and the PDF shows the pages with that box.
- `tex.host_form_state(index)` returns whether a saved box looks in the PDF as it did when it was saved, and whether it is written yet. LuaTeX writes most boxes only with the first page that uses them, and takes `xformattr`, `xformresources` and the colours of that moment. A page that uses a box depends on this and on what the box has in it.
- `tex.host_image(index)` returns the file, page, type, page box and attributes of an image, and whether its colours change on the way into the PDF. LuaTeX fixes `\pdfimageapplygamma` when it begins the PDF. Before that, asking counts as a read of the register.
- `tex.host_macro(name)` returns the body of a macro. PGF names its objects there. It counts as a read of the page. Anything that is no macro gives `nil`, and the name stays undefined if it was.
- `tex.host_page()` returns the resources of the pages, and their attributes from `pageattr` and from `pagesattr`.
- `tex.host_color(stack)` returns how a colour stack writes, whether each page starts with it, what it starts with in a form, and all that is on it now.

Lua keeps only the lists of saved boxes from one page to the next. Everything else on a page comes from LuaTeX when the page is made, so its record shows it.

### Running and output

Call `api.step(argv)` once, then `api.step()` at each wait. The raw exports are `callMain`, `_host_go_on()`, `_host_waits()` and `_host_sync_files()`. Never sync the registered sources. Wait queries have no side effects. `_host_waits()` returns a bit mask. Bits 1, 2, 4, 8 and 16 mean explicit `tex.host_wait()`, tick, line, paragraph and page. Zero means no pending wait. Requests coalesce at the outer command boundary. `step().reasons` lists all matched names in that order, and `reason` is the last of them. At exit (including a caught Emscripten exit) the result has `reasons: ["end"]`. Check `status` and consume `writes` and `tail`. Count physical pages via `onPage`.

The adapter detaches completed event data before invoking a consumer. Callbacks are synchronous. Do not reenter the engine. An exception can leave the interpreter midway through a command. Discard events since the last checkpoint and restore it completely before resuming, or discard the instance.

- `m._host_arm(tag)` selects the next broken paragraph. Use a fresh positive attribute value below 2²⁷, or zero to disarm. `onParagraph({bytes,tag})` receives the binary paragraph list. The Lua callback tags the actual lines and searches nested boxes at shipout. One selection can be active. A paragraph can span pages or produce no visible lines. For an edit, arm only after reaching its input.
- `onPage` runs synchronously after each physical shipout and stdio flush. `number` starts at one. `bytes` is the page list in the format that [compiler-api](../../packages/compiler-api/src/display-list/format.ts) reads, `tag` the selected paragraph or zero. These two fields require the Lua hook. `links` and `destinations` have the driver's PageLinks shape in big points from the top left. LuaTeX supplies unrounded rectangle edges with margins and named destinations before PDF close. Include all destinations, even those referenced only later. The adapter handles named internal actions and literal URI actions. The latter accept a single `/A` dictionary with `/S/URI`, one balanced literal `/URI` string, optional `/Type/Action` and optional preceding `/Subtype/Link`. Decode PDF escapes, octal bytes and line continuations before strict UTF-8. Every other action is a link that the host can't follow, see [below](#links-that-lead-elsewhere). Refuse reuse for a page with `unsupported`, for raw PDF objects, unreviewed annotations and page transformations. Validate URLs in the consumer. A complete export needs a clean run through PDF close. The `-draftmode` switch retains the backend traversal without producing a usable PDF.
- `writes` is an ordered list for paths accepted by `auxiliary(path)`, by default under `/doc/` except PDF and log. Each event carries path and generation. Start from the input bytes at generation zero, clear on `truncate:true`, then apply `bytes` at byte offset `at`. A second truncation starts another generation, even within a page. `reads` on `onPage` and `step().tail` lists the accepted auxiliary paths opened for reading (including failed probes such as `\IfFileExists`) during that page or during closing. The closing phase matters for list files materialized from the auxiliary file. The adapter supports regular MEMFS files. Arbitrary renames, unlinks, partial truncations, duplicated descriptors, pipes and custom devices need a different file adapter.
- `insert(m, line)` uses `_malloc`, `_host_insert` and `_free` to queue a single trusted TeX line in the restored interpreter. TeX performs the assignments with the current catcodes, grouping and ownership rules. For example, queue global definitions using `\expandafter\gdef\csname ...\endcsname`. The call rejects pending redispatch, newlines and oversized input. Use a pause before any expansion that needs the new value. The host cannot replace tokens already expanded into a box.

### Links that lead elsewhere

A page may have links that a preview can't follow: to the next page (`/Named`, as in the navigation symbols of beamer), to another file (`/GoToR`, `/Launch`), to a page by its number, or to a script. Fields of forms are among them too. `page.unfollowed` has them as `{box, action}`, with the box as in `links`. `action` is the text of a `user` action, or for others what the document asked LuaTeX for, such as `goto file{a.pdf} page 2 {/Fit} newwindow`, with everything LuaTeX read. The list is missing on a page without such links. They don't keep a run from stopping: the text is constant, the boundary compares it as long as it waits in a box, and `record.links` compares it on its page.

`page.unsupported` has the text of actions that doesn't say all: one with a reference to an object, such as `/JS 12 0 R`, and one with a comment or without a closing parenthesis, which the adapter doesn't read. Of a `goto`, these are only the tokens that LuaTeX writes into the PDF as they are, after `page N` and after `struct` with a file. Such a link is in `unfollowed` too. Names of files and destinations are strings and can hold anything. No record compares what is in the object, so refuse to reuse a page with one. Actions of article threads set risk 8 instead.

### Recording

Pin the wall clock and TeX random seed before comparing independent runs. In a dedicated engine worker, set `Date.now = () => 1772323200000` before instantiation and keep that value for the run. Set `TZ=UTC`, `SOURCE_DATE_EPOCH=1772323200` and `FORCE_SOURCE_DATE=1` in `m.ENV` before startup. [The book harness](test/book.mjs) uses this clock and the resulting deterministic seed from LuaTeX's startup time. Setting the environment alone leaves the real-time seed variable. Where the host controls the TeX prologue, it can explicitly issue `\setrandomseed 12345` after enabling primitives and before the first random draw, as in [the smoke test](test/smoke.mjs). Keep the clock fixed as well. On restore use the saved generator state without reseeding.

Pass `recording:false` to disable the equivalent-table recorder before startup. Keep callback and page events separate. The host receives zero or more page events followed by one `onRecord` at the end of the shipping command. A command shipping multiple pages has one combined record and sets risk 16. No intermediate page is resumable. The same applies to Lua callbacks inside that command.

`onRecord({risks,errors,rows,boundary,links,pdfFinal,streams,auxLines})` owns its decoded data. With recording off, expect only `risks`, `errors` and empty `streams` and `auxLines`, and no `tail.close` at the end. Each row has a spelling or numeric slot as `key` and two unsigned words `lo,hi` of the logical value digest. Interpret the lower 16 bits of `flags` as a mask, and `flags >>> 16` as the incoming line dependencies of the value at the end of the page. Keep all 32 bits unsigned in the store.

| Flag | Meaning                                                                                               |
| ---: | ----------------------------------------------------------------------------------------------------- |
|    1 | The page may need the binding in force at its start. A temporary assignment alone is not a read.      |
|    2 | Replaced at page end. Includes in-place box changes and resets of input levels on file open or close. |
|    4 | Install this digest in the host's map. Carry it forward until replaced.                               |
|    8 | Always compare the current value, including across pages where this key has no row.                   |

Compare the **union of keys in both runs**, including keys touched on just one side. At a boundary a key with no installed value differs from every digest, even zero. Keep a presence bit when rewinding values. A font or table touched on just one side always blocks while the other has no value. An image handle allocated on just one side blocks when the old suffix needs its binding. A file open on just one side fails the ordered input stack comparison even if its line number is dead. A closed level with an installed reset value is distinct from a level never seen.

Failed lookups in `page.missing` are additional incoming reads by spelling, including failures of `\ifcsname`. Never compare control sequence slot numbers across branches.

Walk the old suffix backwards, with two sets of keys. Start the page set empty and seed the closing set with `step().tail.close.keys`, `tail.missing` and the keys of `tail.auxLines`. For each set, **before** rewinding any row, union `flags >>> 16` for the rows whose keys are in that set. Remove keys with bit 2. For the page set add keys with bit 1 and the missing spellings on this page. Finally add `0x80030000 + k` to each set for each bit `k` in its union. A local definition can escape via a saved slot and be restored several pages later. Bit zero links those saves across pages. Bits 1 through 14 represent open files. Bit 15 is internal and never emitted. Deeper inputs and expansions beyond 64 nested definitions fall back to direct reads. See [the offline comparison](test/reuse.mjs).

### Which binding a page needs

A read of a temporary definition does not need the previous one. For example,
`{\def\a{B}\a}` leaves the incoming `\a` in force. With no other use on that
page its row has neither bit 1 nor bit 2. Bit 4 can still install a digest.
Skip that row when looking for the first later use. A read on the next page
or at close must still reach the earlier definition. By contrast,
`\gdef\a{B}\a` replaces it (2), and `\edef\a{\a B}` needs it too (1 and 2).

At page entry every current binding is incoming. Bit 2 tracks whether the
active binding has been assigned since then. When TeX actually saves an
`eqtb` entry, `save_origin` records this distinction at the same stack index
as its line and object dependencies. This includes `restore_zero` for an
undefined name. Each nesting level gets its own save. Further assignments
at that level use the same save. On restoration of an incoming value clear
bit 2, preserve bit 1 and re-enable the first-read hook. An internal flag
keeps the slot in the list of touched keys exactly once. The flags for this
bookkeeping never reach the host. A global assignment wins at group exit
by TeX's usual level test, including with `\globaldefs`. Discard its cancelled
save. Tokens from `\aftergroup` run with the surviving definitions.

At shipout charge any incoming binding still saved as a read. The boundary
compares saved values, their levels and names, and whether the current level
will cancel restoration. This last test matters even when the local and
global values are identical. A save carried into another page therefore
restores a known binding and counts as a write on that page. The origin
bytes (one per save slot) and current flags live in marked Wasm memory.
Restore them along with the stack even at a wait in the middle of a group.
The line and object dependencies alone do not tell whether the saved
binding was the one in scope at page entry.

Only the direct fetch by `get_r_token` in normal scanning, away from an
alignment delimiter position, can omit the old meaning of a redefinable
name. The test for a space uses the packed token, even for a name let to
a space, brace or parameter character. The callers need the slot for
definitions, `\let`, `\futurelet`, shorthand definitions, `\read`, Lua
commands, fonts, font copies and letterspacing. The active destination of
`\letcharcode` comes from a number. Frozen tokens, error recovery, nested
scanners and callbacks have no general exemption. Errors prevent reuse.
The right side of a copy, an expansion in `\edef`, arithmetic, `\ifx`,
`\ifdefined`, `\meaning`, `\csname` and failed lookups still count.
So do ordinary token scans, including unexpanded bodies, arguments and
skipped text. They can test for outer commands, conditionals or delimiters.
A token stored in a list is fetched again when the list runs.

The rule covers named slots (also beyond `eqtb_size`) and the full range
of count, attribute and dimension registers. Keep conservative reads for
internal or mutable local slots such as boxes, glue and token registers,
local font definitions, an incoming value already at this group level,
and a local equality test that skips a save. At top level an equal
assignment still guarantees the assigned value.

Record a direct write even when the preceding definition skipped a save.
`\font`, `\letterspacefont` and `\copyfont` first define the name as
`\nullfont`, then fill in the font ID. If the outer name already means
`\nullfont`, the ID survives the group. Keep the read and mark the write
so the page reports the new digest. With a real save, restoration clears
the write to the temporary binding as usual. A plain local `\let` to the
same font only reads. Lua's `tex.enableprimitives` also tests a name and
writes it directly when undefined. Record both operations.

Releasing the old reference needs no TeX meaning. Assignment and restore
traces that inspect a meaning use the normal read hooks. Lua setters such
as `token.set_macro` use the same definitions. `token.get_macro`, token
scanners and `tex.count` reads in Lua use the ordinary accessors. This
does not cover arbitrary Lua state. Keep the Lua and callback risk checks.

### Numeric keys

The following unsigned numeric keys track tables, fonts, input line numbers and PDF object counters. Tables and fonts emit flags 15 when touched (including group restorations) and are always compared by logical value, ignoring allocation layout; an assignment followed by restoration to the original value can converge again. Input line numbers and PDF object counters use normal read/write liveness (flags 1, 2 and 4) so shifted lines or shifted object numbers block only when a later page observes them.

| Base plus index                   | State                                                                                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0x80000000` + 1 through 7        | Lowercase, uppercase, space factor, math codes, delimiter codes, math family fonts, math parameters, in order                                                     |
| `0x80010000` + table              | Catcodes, including copies and initialization                                                                                                                     |
| `0x80020000` + language           | Hyphenation character codes                                                                                                                                       |
| `0x80030000`                      | Base input and dependencies of saved definitions, updated every page                                                                                              |
| `0x80030000` + level              | Active input line number at open-file level `level` (`1` is the main file). Reset on open/close at `level`                                                        |
| `0x8003ffff`                      | Saved input lines (`nest` modeline, `save_stack` `saved_line`, conditional `if_line`, and SyncTeX mode, tag and line)                                             |
| `0x80040001` through `0x80040007` | PDF counters: `pdflastobj`, `pdflastannot`, `pdflastlink`, `lastsavedboxresourceindex`, `lastsavedimageresourceindex`, `lastsavedimageresourcepages`, `pdfretval` |
| `0x80040008`                      | PDF object-number layout (`obj_ptr`, written status, annotation layout, object/form/image/font object-number bindings)                                            |
| `0x80040009`                      | Document PDF state (`pdfFinal`), read when Lua inspects document metadata                                                                                         |
| `0x90000000` + object number      | Image handle binding to a dictionary index, installed on allocation and read for a reference to an earlier image                                                  |
| `0xc0000000` + font               | Font identity, PDF font attributes, dimensions, expansion, hyphen and skew characters, protrusion, expansion factors and character tags                           |

Input line reads are recorded on `\inputlineno`, Lua `tex.inputlineno`, `status.linenumber`, `tex.nest[i].modeline`, `node.synctex_line`, `hpack_quality`/`vpack_quality` callbacks, active `\synctex`, and expansions of macros whose `\edef` read a line. Each read makes the level's key live for pages, with one exception: while TeX expands a `\write`, a `\message` or `\errmessage`, or the body of an `\edef`, a read stays confined to that text if its digits go straight into it. This needs the scan of that text itself to fetch a direct `\the\inputlineno`, or a macro without parameters whose body has only letters, spaces and other characters. A confined read then means:

- In a `\write` to a file, it appears in `auxLines` as `{level,key,path}` and does not block pages.
- In a message, or a `\write` to the log or terminal, it is dropped. Diagnostics and `.log` do not count as pages.
- In an `\edef`, the macro depends on the line. Each use of the macro is judged by the same rule.

Everything else is a page read, even if the text goes nowhere: digits fetched by `\expandafter`, `\expanded`, `\number`, `\romannumeral`, `\csname` or a macro taking arguments, a macro whose body holds a control sequence, any conditional, and `\directlua`, `\immediateassignment` and `\immediateassigned`. Such code can choose a branch by the line number, and the old run cannot show the side effects of a branch it skipped. Some harmless reads are therefore counted too, such as `\number\inputlineno` in a message. Levels above 14 always count as page reads.

One conditional reads no line: `\ifx` between a macro with an empty body that depends on no line and a macro whose `\edef` met a direct `\the\inputlineno` before any other use of a line. The second body holds digits on every line, so the two always differ. `bookmark` tests each `srcline` this way. The digits it then writes appear in `auxLines`. Without the direct `\the` a body can be empty on some lines, such as after `\expandafter\gobble\the\inputlineno`, and the test counts as a read.

Keep `page.reads`, `record.auxLines` and their closing counterparts even when their paths also occur in `writes`.

The host still has to rule out what the recorder cannot follow: line numbers kept in Lua variables or tables, Lua callbacks that take tokens while TeX reads a line, and code that reads its own `.log` or terminal output back.

PDF object-number layout (`0x80040008`) is marked read when Lua counts written and dropped objects (`pdf.getnofobjects()`), TeX or Lua reads an absolute object number (`\pdflastobj`, `\pdflastannot`, `\pdflastlink`, `\pdffeedback pageref`/`xformname`/`fontname`/`fontobjnum`), inspects an opaque resource macro (such as `\xdef\res{\useimageresource\the\lastsavedimageresourceindex}`) outside `\useimageresource`/`\useboxresource`, or references an earlier object or form (`\pdfextension refobj`, `\useboxresource`). The list of a page does so too for each saved box in it, with `tex.host_form_state`. A form's part of the layout has its nodes, its own and the shared attributes and resources, and whether it was written as it was saved. The exception for a fresh index applies only to a direct matching last-index primitive or an exact primitive-and-digits wrapper consumed intact by its own command. Scanning width, height or depth, expanding after a sign, taking digits as macro arguments or testing the number still records an observation. A cached image uses its binding row. Only admit reviewed producers and consumers of these handles. Computed indices, raw object numbers, arbitrary token manipulation and Lua that retains handles need an independent proof or a complete run.

Font rows also cover the character map, boundary characters, glyph width, height, depth and italic correction, and the contents of kern and ligature tables. Loading or updating a font through `font.define`, `font.setfont` or `font.addcharacters` marks it for comparison. A font digest cannot certify the Lua font table, shaping callbacks, virtual commands or external font data.

Compare `boundary` and `streams` together. `boundary` covers live state that later pages or PDF close can still read: pending lists (including deferred writes, PDF actions, and referenced objects and forms by content), attributes, boxes, inserts, marks, saved values (omitting `saved_line`, tracked under `0x8003ffff`), nesting, conditionals, alignments, page builder, random state, input tails, parameters, colour stacks, `link_state`, image dictionaries by index (without raw object numbers), and canonical sorted destination trees (both defined and unresolved destinations, catching destinations that disappear and would move to the last page on PDF close). Past shipped link actions, outlines, openaction and raw `obj_ptr`/`last_*` history stay out of `boundary`. The boundary also compares TeX and Lua page, inherited page and form attributes and resources, backend page and image settings, font map operations and glyph mappings. In particular, `\pdfvariable pagesattr` can rotate a whole page tree at close even if the page lists agree. The boundary includes each allocated language's `\prehyphenchar`, `\posthyphenchar`, `\preexhyphenchar`, `\postexhyphenchar` and `\hyphenationmin`, its patterns and its exceptions. Exceptions are compared as the table that they are, so their order and exceptions that were replaced don't matter. The order in which `lang.hyphenation()` lists them to Lua is not compared. Patterns are compared by all that was loaded and cleared, in that order.

User-defined whatsits are compared wherever nodes are, by ID, type and value: a number, a string or tokens by content, a list of nodes or attributes by walking it. A Lua value (type 108) can be anything and sets bit 64. So does Lua code that changes the subtype of any whatsit, and Lua code that changes the type while a node has a value, unless both types are numbers. A list that Lua broke sets it wherever it waits: with a freed node, with attributes that are none, without an end, more than 64 user-defined whatsits or 1,000 lists deep, and also an action with a number where its other fields announce tokens. The record then stops walking, as it can't be interrupted. Lua's own properties of nodes are not compared. As with every node, a change through a reference that Lua kept from an earlier page is seen only if that page also reads the box again, for example with `tex.box`.

`links` summarizes the current page's destination and action tokens. `pdfFinal` summarizes outlines, openaction, TeX and Lua catalog, info, names, trailer and trailer ID, compression, file and metadata switches and explicit font character inclusion. A Lua metadata read makes this state live through `0x80040009`.

### Deciding what to keep

Require complete old records through a normal end, with status 0 or as in [After an error](#after-an-error), including `tail.close` with its cumulative `risks` and `errors`. Require the same inputs, clock, environment and package policy apart from the known edit. Refuse ambiguous inputs, reads through aliases and untracked side effects. The recorder blocks when a line number could choose a side effect inside a write, a diagnostic or an `\edef`, see [the rule above](#recording). Engine events alone cannot certify arbitrary TeX or Lua.

1. **Pages.** Compare after the edit has been consumed on both sides. Match the ordered source stack by canonical path, remaining lines **and actual unread suffix bytes**. Match `boundary` and `streams`. Open outputs have `{stream,path}`, inputs also have `readAt`. Verify file versions, generations and positions separately. Block on differences in always-compared keys or keys in the page set. Keep the new prefix, including its own links and destinations. Never use a page's `links` or `pdfFinal` in place of the boundary.
2. **Readback.** Collect paths with a different prefix generation or bytes, and paths in later `auxLines` for changed line keys. Block pages if any such path has an open reader or appears in a future page's `reads`. Include failed probes. A changed closing key or a path read at close (`tail.reads`) also blocks unless the closing code has been reviewed and cannot add pages or change their links, destinations or bookmarks. For example, code that conditionally ships a box after reading the last auxiliary file must block even when the old run shipped nothing there.
3. **Files.** Only reuse the old suffix of writes if pages qualify, no later write depends on a shifted line, and no closing dependency differs. This is equality of the append/truncate sequence after the stop. It allows a different prefix. Rebase an offset only with proof that the suffix appends. Keep every truncation, including at close.
4. **Repair and export.** Otherwise keep eligible preview pages only. Finish an independent run on the edited input with the original starting files before exposing bookmarks, exporting, or supplying inputs for another pass. Never feed a provisional splice into TeX. A difference in `pdfFinal` is sufficient reason to rebuild final PDF state. Even equality cannot authorize splicing PDFs or skipping close.

The book check opts into reviewed closing code. In the pinned `bkm-pdftex.def`, the decimal `srcline` field is read by `\BKM@SourceLocation` for a missing-action diagnostic. Destination, action and title come from other fields. [The oracle](test/repairs.mjs) replaces only the decimal digits of that field in the matched record for the edited source, using the actual line delta, and compares every byte. It also checks list page numbers against both ordered auxiliary records. This check runs **after** choosing a stop. No regular expression is a permission to ignore a field or to trust another package version.

`risks` is cumulative. Refuse reuse on unknown bits, unsupported page events or untracked effects. Document and package Lua, including the host hook, can both trigger the first two bits. The recorder neither infers trust nor compares the Lua heap. Require an independently audited policy for those bits or run to the end.

Only allow bits 1 and 2 under the [Lua policy](#lua-loads) and while the three new bits below are clear. A call to `pdf.includeimage` or `pdf.includefont` can write an image or initialize a font and allocate PDF objects. Either now blocks reuse even if its caller was trusted.

|    Bit | Reason                                                                                         |
| -----: | ---------------------------------------------------------------------------------------------- |
|      1 | TeX entered Lua, including direct, deferred and function calls                                 |
|      2 | Callback registration, replacement or removal. `page.callbacks` gives names and Lua type codes |
|      4 | Reserved, formerly incomplete catcode tracking                                                 |
|      8 | Link to an article thread, or outline with `useobjnum`                                         |
|     16 | Multiple shipouts in one command                                                               |
|     32 | Pending Lua, Lua-backed literal or opaque input stream                                         |
|     64 | User-defined whatsit with a Lua value or a changed type, or any list or action that Lua broke  |
|    128 | PDF article thread                                                                             |
|    256 | Unfinished math list or saved math state                                                       |
|    512 | Reserved, formerly new hyphenation patterns or exceptions                                      |
|   1024 | Opaque PDF object, including external data or Lua objects                                      |
|   2048 | Unhandled node                                                                                 |
|   4096 | Unhandled whatsit                                                                              |
|   8192 | Unexpected alignment structure                                                                 |
|  16384 | Unidentified image resource                                                                    |
|  32768 | Unrecognized save entry                                                                        |
|  65536 | Active SyncTeX, including source data on stored nodes. Rebuild the sidecar                     |
| 131072 | A Lua load was refused or had no host decision                                                 |
| 262144 | Lua called `pdf.includeimage` or `pdf.includefont`                                             |
| 524288 | TeX has reported an error, including a recovered one. See [After an error](#after-an-error)    |

These 64-bit digests can collide. The comparison assumes stable fonts and external resources, fixed clocks, immutable unedited inputs and a reviewed set of primitives and callbacks. It does not account for arbitrary Lua or PDF semantics, external side effects, or changes to files read outside the tracked filesystem. Diagnostics and `.log` lines are excluded by design; preserve diagnostics separately. A match is a candidate for preview reuse, never a substitute for finishing a PDF export.

### After an error

A document with one recovered error, such as an unknown command, need not lose early stops. What TeX does after an error is ordinary TeX state, which the records cover. Its own state for errors is in `boundary`: the interaction mode, and the errors since the last paragraph ended, because TeX gives up at 100 of them. `errors` counts what has been reported since the start of the run, so the difference between two records says how many belong to a page.

A host may ignore bit 524288 if it does all of this:

- It requires that both runs were in nonstop mode without `-halt-on-error`, and that the old run ended by itself, after all its pages and with a `tail.close`. A run that TeX gave up is no complete old run.
- It keeps the messages of the new pages and of the kept old ones, with their lines moved as the edit moved them, and drops those of the pages that were replaced. The exit status is 1 if any are left.
- Its Lua policy refuses code that reads `status.lasterrorstring`, `lastluaerrorstring` or `lasterrorcontext`, also through `status.list()`, or registers a callback for errors, unless that cannot change a page. No record shows such reads.

`\show` and its relatives count as errors too.

### Lua loads

Pass `trustLua(chunk)` to `attach`. Answer synchronously with the boolean `true` to accept a load for the purpose of preview reuse. The first run also loads the engine's own start code (`buffer`) and code from the format (`register`), so a policy has to know those by their hash. Missing policy, exceptions, other answers and chunks over 32 MiB set bit 131072. The engine still compiles and executes Lua normally. A refusal sticks even if recording is disabled or the chunk fails to compile. Restoring linear memory restores the decision history. Keep the policy and its inputs fixed for the lifetime of every checkpoint.

The callback receives `{kind, name, bytes, binary, callers}`. The `Uint8Array` belongs to the host. Its length and contents are exactly the blocks returned to the parser, including embedded zeroes. The file loader may have removed a BOM or replaced a shebang. A failed parse need not read to EOF. `binary` means the first byte is the Lua signature byte. Names and source labels are diagnostic strings, decoded as UTF-8 up to the first zero. Never authenticate code by a label.

| Kind               | C entry                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| `direct`           | Expanded TeX token list through `luatokencall`, including aliases                  |
| `late`             | Deferred tokens or a node string compiled at output                                |
| `virtual`          | String command in a virtual font                                                   |
| `file`             | Lua file loader, including the file searcher of `require`, `loadfile` and `dofile` |
| `string`, `reader` | Lua `load` or `loadstring` on a string or reader function                          |
| `register`         | Undump from a Lua bytecode register                                                |
| `buffer`           | C buffer, including embedded startup code                                          |
| `other`            | Unclassified C caller of `lua_load`, and `loadfile` without a name                 |

For `string` and `reader`, `callers` contains up to two Lua frames, nearest first, stopping at C or a tail call. A function that a finalizer or a hook interrupted is no caller, so the list ends before it. The second frame distinguishes generators behind a common wrapper. Each supplies `source`, current `line`, function definition line `defined`, `file` and `tail`. `source` starts with `@` for a chunk with the name of a file, lines count from one, and `defined` is zero for the main function of a chunk. Only a function parsed from file text has `file: true`. A caller using a file-like chunk name or reloading a dumped function cannot set it. A tail call can erase its caller. Refuse if a necessary frame is absent. Require the reviewed file bytes, protected path and call site, and review what data the generator can turn into code. A file can be writable, and even a genuine wrapper can forward arbitrary text.

`cacheLua(policy)` memoizes positive answers for short direct, late and virtual chunks by kind, name and exact bytes, up to 4,096 entries. Use only for a pure policy. A policy depending on file state, call order or counters must check those separately on every invocation. No policy is supplied by the package.

The only call to Lua 5.3's protected parser in this build is in `lua_loadkind`, also used by `lua_load`. It covers both the text parser and the binary undumper. The bridge brackets each attempt, copies each reader block once without rereading it, and reports the decision before the loaded function can escape. A reader can itself load more code. Each nested attempt has its own buffer. Assigning a function to a register, node, callback or slot does not compile new code. Reading bytecode back through the parser is another checked load.

This accounts for code creation under a pinned engine and format, with native extensions and shell access unavailable. It does not prove the behaviour of an accepted function. Review its inputs, upvalues, global state, calls through other functions, generated files, callbacks, token operations and observable effects on later pages. Reject unknowns. In particular a trusted package must not let document data change later output through unrecorded state. Neither checking loads nor refusing reuse sandboxes untrusted Lua.

### Checkpoints and raw ABI

Keep the same instance. Save the complete linear memory initially, including the 8 MiB shadow stack. Then save every marked 256-byte block and clear the flags between captures. The linker reserves bytes 1024 through 16781311 for the flag table and padding. Flag `1024 + (address >>> 8)` belongs to the addressed block. Exclude the reservation from the image and clear it after applying patches. Reacquire `m.HEAPU8` and `marks(m)` after growth. The module can address 4 GiB, which is not a browser memory budget. Bound the entire browser to 2 GB, including history and outputs. The heap cannot shrink. Zero newly grown regions when returning to an earlier, shorter image. Include unsaved writes when undoing a branch. Extra host writes must call `m.markBytes(address,length)`.

Save `api.save()` alongside memory and a separate snapshot of mutable file contents and directory state. This metadata holds the Wasm stack pointer, live stream identities, descriptor numbers, flags, ordinary byte offsets or source versions and lines, output generations, and unfinished events. Restore memory and files first, replace source versions, then call `api.restore(saved)`. Restore the original MEMFS nodes. Keep the pending `files.reads` and `auxLines` even for a mid-page wait. Treat snapshots from earlier adapter versions as incompatible. A close clears the descriptor on the retained stream object. The adapter reinstates it. Failed rebases invalidate the attempt. The helper provides neither persistent serialization nor a checkpoint store. Resets, errors and new instances require a fresh base.

The only mutable Wasm global is the stack pointer, accessible with `stackSave` and `stackRestore`. [marks.py](marks.py) rejects unhandled writes and mutable segments. [mark-glue.mjs](mark-glue.mjs) pins the pre-instrumentation script and covers typed stores, UTF-8, FS reads and mapped copies. Audit aliases before changing that pin. [bridge.c](bridge.c) calls `sourceLine(fd,p,capacity,reading)` (length, bit 30 for pause, −1 EOF, −2 fall back), and `event(kind,p,n,a,b,c,d)`. Pointers expire on return. Kinds 1–9 are missing spelling, callback, shipout, named link, raw action, destination, record, paragraph and page list. Kind 14 is another `goto` action, in the words of LuaTeX. Before it, kind 15 has each part that goes into the PDF as it is. Kind 10 precedes the record for each open TeX stream, with `a,b,c,d` giving the stream number, descriptor, read position (−1 for output) and input flag. Kind 11 identifies a `(level, fd)` read during an auxiliary `\write`. Resolve its descriptor immediately. Kind 12 reports closing reads with the same row layout, no trailer, cumulative risks in `a` and the number of errors in `b`, as in kind 7. After cleanup and `lua_close`, kind 13 updates both, preserving the keys captured by kind 12. A missing close is still a failed proof. The separate `luaChunks` callbacks are `begin(kind,name)`, zero to two `caller(source,line,defined,file,tail)`, `write(p,n)` for each block and `end()` for the decision. Strings and lists in events use byte lengths. Geometry uses signed scaled points. The record uses a row count and 24-byte little-endian rows of slot, flags, low, high, spelling pointer and length (six 32-bit fields). In kind 7 the last three rows hold the boundary, page link and final-PDF digests. The adapter copies all borrowed data before returning.
