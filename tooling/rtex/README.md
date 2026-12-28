# The LaTeX engine for browsers

`build.sh` makes two LuaHBTeX engines. The application still uses `host.wasm` with the core of realtime-tex. The checkpoint engine, `live.wasm`, has its own glue, format identifier and checksums. It needs no Rust core. Both come from the same verified TeX Live source tree.

    sh tooling/rtex/build.sh <empty folder outside the repository>

It needs Linux on x86-64, Docker, curl, git, patch, tar with xz and the checksum programs of coreutils, about 7 GB, and 5 to 20 minutes. The files are then in `out/`:

| File                               | Is                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `rtex-engine-<version>.tgz`        | The engine as a package, with its licences                                       |
| `rtex-engine-<version>-source.tar` | Everything it was built from. Whoever passes the engine on has to offer this too |

## The same bytes everywhere

The sources, both containers, Rust's standard library and the crates are pinned by checksum. Everything is downloaded first, and the engine is then compiled without network. `build.sh` ends with an error if the result differs from `checksums.txt`. The workflow [Engine](../../.github/workflows/engine.yml) runs it for each pull request that changes this folder.

After a change, run it, look at what changed, and put the checksums that it prints into `checksums.txt`. Raise `version` in `build.sh` too. If `host.wasm` changed, build the TeX Live bundle again too, because a format of LaTeX works only with the engine that made it.

## From the published source

`rtex-engine-<version>-source.tar` contains this folder as `recipe/`, both sources beside it and the two bundle reader modules in `texlive/`. Then only the containers, Rust's standard library and the crates are downloaded:

    tar -xf rtex-engine-<version>-source.tar && cd rtex-engine-<version>-source
    TEXLIVE_SOURCE=texlive-20260301-source.tar.xz RTEX_SOURCE=realtime-tex.tar sh recipe/build.sh <empty folder>

## Changing the core

The core comes from the branch `unitex` of [our fork](https://github.com/ZTL-UwU/realtime-tex/tree/unitex) of realtime-tex, whose `UNITEX.md` lists what differs from the original and how to take over a new version. After a change there:

1. Tag the commit with the new version of the engine, such as `0.0.11-unitex.3`, and push both. A commit that no branch or tag has can disappear.
2. Put the commit into `rtex_commit` in `build.sh`, and into `rtex_sha256` what `git archive --format=tar --prefix=realtime-tex/ <commit> | sha256sum` prints.
3. Go on as after any other change, above.

## Publishing

Run the workflow _Engine_ on `main` by hand with _publish_ on. It builds the engine once more and puts both archives into a release of the repository.

## Files

| File                                     | Does                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `luatex.patch`                           | Lets LuaTeX return to its host between two commands and go on later, and lets the host stop it. GPL 2 or later, like LuaTeX. The engine as a whole is under the GPL 3 or later, because of MetaPost's library |
| `tick.c`                                 | How LuaTeX asks the host                                                                                                                                                                                      |
| `hash.c`                                 | A checksum of blocks of the engine's memory, to find what changed since a snapshot                                                                                                                            |
| `engine.sh`, `core.sh`, `pack.sh`        | The steps inside the containers                                                                                                                                                                               |
| `start-again.mjs`                        | Changes to the script that Emscripten writes                                                                                                                                                                  |
| `notices.mjs`, `licences/`, `package.md` | The licences and the README of the package                                                                                                                                                                    |
| `smoke.mjs`                              | Runs the finished engine without TeX Live                                                                                                                                                                     |

Where the changes come from: the reports on [R2](../../docs/spikes/R2-snapshots.md), [R3](../../docs/spikes/R3-core-without-threads.md) and [R3b](../../docs/spikes/R3b-memory.md).

## Checkpoint engine contract

The recipe links the existing host first, applies [live.patch](live.patch), rebuilds LuaTeX with [record.h](record.h) and [bridge.c](bridge.c), then instruments the linked module. The package contains both engines. Its new version does not change which release the application installs. The LuaTeX changes and live adapter use GPL 2 or later. MetaPost makes the linked module GPL 3 or later.

### Format and inputs

The standalone engine build, including both smoke tests, needs no TeX installation. As with the existing engine, the LaTeX format is a TeX Live asset. Set `TEXLIVE_BUNDLE` to the existing bundle directory (containing `version` and the addressed objects) when running `build.sh` to also make and verify `out/live-lualatex.fmt`. This step needs the repository's Node version. To repeat just that step, from the repository root, with absolute paths:

    node tooling/rtex/test/format.mjs "$OUT" "$TEXLIVE_BUNDLE"
    (cd "$OUT" && sha256sum -c "$RECIPE/format-checksum.txt")

The input bundle must match the old host. Its format is never loaded for this dump. The new engine runs `lualatex.ini` under the job name `lualatex`, with a fixed clock, and writes format ID `0x55580101`. In a live-only mount, substitute the new bytes **and size** at `/texmf-dist/web2c/lualatex.fmt`. Leave the shared bundle alone. Key caches by both Wasm and format digests. The dump stays outside the engine package.

Create the synchronous module from `live.mjs` with an `instantiateWasm` callback for `live.wasm`, mount files, then call `attach(m, options)` from [protocol.mjs](protocol.mjs). See [test/book.mjs](test/book.mjs) for the mounting order. Load `tex/pages.lua` once at the LaTeX `begindocument/end` hook with `rtex-dl.lua`, `rtex-dl-fonts.lua` and `rtex-dl-walk.lua` accessible. Use a trusted loader and protected paths in a product host. The local test harness takes trusted books only.

`sources` maps canonical, absolute FS paths to `source(bytes)` from [sources.mjs](sources.mjs). Keep those bytes immutable. The engine's line reader requests one physical line by descriptor and copies it into TeX's buffer without libc read-ahead. File callbacks and unregistered inputs retain LuaTeX's normal readers. Register each editable input before starting. Change versions only when restoring. Keep the mounted bytes consistent for other readers. LF, CRLF, bare CR, an empty file and an unterminated last line are supported. An overlong line (including the space TeX needs after it), a `\read` from a registered file, or saving an open registered stream outside this reader is refused. This includes an unconsumed `\openin` stream. Do not rebase Lua readers, pseudo-files or unregistered reads.

`onLine(path, line)` sees a one-based line after copying it. Return true to request a line wait. The saved position is the count of complete lines already delivered, with the next column always zero. The actual unread tail, including any expansion, is in TeX memory. A saved position moves only if all the consumed bytes agree, or if the entire last delivered line and suffix still agree at a line boundary. Otherwise restart earlier. A successful move updates `line` or the suspended parent's `line_stack` through `_host_move(fd, delta)`. Matching positions alone cannot authorize reusing a suffix.

### Running and output

Call `api.step(argv)` once, then `api.step()` at each wait. The raw exports are `callMain`, `_host_go_on()`, `_host_waits()` and the original `_host_sync_files()`. Never sync the registered sources. Wait queries have no side effects. `_host_waits()` returns a bit mask. Bits 1, 2, 4, 8 and 16 mean explicit `tex.host_wait()`, tick, line, paragraph and page. Zero means no pending wait. Requests coalesce at the outer command boundary. `step().reasons` lists all matched names in that order, and `reason` is the last of them. At exit (including a caught Emscripten exit) the result has `reasons: ["end"]`. Check `status` and consume `writes` and `tail`. Count physical pages via `onPage`.

The adapter detaches completed event data before invoking a consumer. Callbacks are synchronous. Do not reenter the engine. An exception can leave the interpreter midway through a command. Discard events since the last checkpoint and restore it completely before resuming, or discard the instance.

- `m._host_arm(tag)` selects the next broken paragraph. Use a fresh positive attribute value below 2²⁷, or zero to disarm. `onParagraph({bytes,tag})` receives the binary paragraph list. The Lua callback tags the actual lines and searches nested boxes at shipout. One selection can be active. A paragraph can span pages or produce no visible lines. For an edit, arm only after reaching its input.
- `onPage` runs synchronously after each physical shipout and stdio flush. `number` starts at one. `bytes` is the RTDL page list, `tag` the selected paragraph or zero. These two fields require the Lua hook. `links` and `destinations` have the driver's PageLinks shape in big points from the top left. LuaTeX supplies unrounded rectangle edges with margins and named destinations before PDF close. Include all destinations, even those referenced only later. The adapter handles named internal actions and literal URI actions. The latter accept a single `/A` dictionary with `/S/URI`, one balanced literal `/URI` string, optional `/Type/Action` and optional preceding `/Subtype/Link`. Decode PDF escapes, octal bytes and line continuations before strict UTF-8. Duplicate keys, other actions, extra keys such as `/Next` and unsupported encodings go to `unsupported`. Refuse reuse for these, numeric or remote actions, raw PDF objects, unreviewed annotations and page transformations. Validate URLs in the consumer. A complete export needs a clean run through PDF close. The `-draftmode` switch retains the backend traversal without producing a usable PDF.
- `writes` is an ordered list for paths accepted by `auxiliary(path)`, by default under `/doc/` except PDF and log. Each event carries path and generation. Start from the input bytes at generation zero, clear on `truncate:true`, then apply `bytes` at byte offset `at`. A second truncation starts another generation, even within a page. The closing phase matters for list files materialized from the auxiliary file. The adapter supports regular MEMFS files. Arbitrary renames, unlinks, partial truncations, duplicated descriptors, pipes and custom devices need a different file adapter.
- `insert(m, line)` uses `_malloc`, `_host_insert` and `_free` to queue a single trusted TeX line in the restored interpreter. TeX performs the assignments with the current catcodes, grouping and ownership rules. For example, queue global definitions using `\expandafter\gdef\csname ...\endcsname`. The call rejects pending redispatch, newlines and oversized input. Use a pause before any expansion that needs the new value. The host cannot replace tokens already expanded into a box.

### Recording

Pin the wall clock and TeX random seed before comparing independent runs. In a dedicated engine worker, set `Date.now = () => 1772323200000` before instantiation and keep that value for the run. Set `TZ=UTC`, `SOURCE_DATE_EPOCH=1772323200` and `FORCE_SOURCE_DATE=1` in `m.ENV` before startup. [The book harness](test/book.mjs) uses this clock and the resulting deterministic seed from LuaTeX's startup time. Setting the environment alone leaves the real-time seed variable. Where the host controls the TeX prologue, it can explicitly issue `\setrandomseed 12345` after enabling primitives and before the first random draw, as in [the smoke test](test/smoke.mjs). Keep the clock fixed as well. On restore use the saved generator state without reseeding.

Pass `recording:false` to disable the equivalent-table recorder before startup. Keep callback and page events separate. The host receives zero or more page events followed by one `onRecord` at the end of the shipping command. A command shipping multiple pages has one combined record and sets risk 16. No intermediate page is resumable. The same applies to Lua callbacks inside that command.

`onRecord({risks,rows,boundary,links,streams})` owns its decoded data. With recording off, expect only `risks` and an empty `streams`. Each row has a spelling or numeric slot as `key` and two unsigned words `lo,hi` of the logical value digest. Interpret `flags` as a mask.

| Flag | Meaning                                                                                        |
| ---: | ---------------------------------------------------------------------------------------------- |
|    1 | Value read before assignment. Local saves and restores conservatively read the incoming value. |
|    2 | Assigned, including in-place changes to box registers.                                         |
|    4 | Install this digest in the host's map. Carry it forward until replaced.                        |
|    8 | Always compare the current value, including across pages where this key has no row.            |

Failed lookups in `page.missing` are additional incoming reads by spelling, including failures of `\ifcsname`. Never compare control sequence slot numbers across branches. For equivalent-table rows, compare differences that the old suffix can read before overwriting them. Include effects at close. Without a complete set of future reads, keep possible dependencies live.

The following unsigned numeric keys emit flags 15 for a touched table or font, including group restorations. Compare the full value even if no later read was recorded. The table digest includes non-default entries, validity and pending restorations. The comparison ignores allocation layout. An assignment followed by restoration to the original value can converge again.

| Base plus index            | State                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `0x80000000` + 1 through 7 | Lowercase, uppercase, space factor, math codes, delimiter codes, math family fonts, math parameters, in order      |
| `0x80010000` + table       | Catcodes, including copies and initialization                                                                      |
| `0x80020000` + language    | Hyphenation character codes                                                                                        |
| `0xc0000000` + font        | Font identity, dimensions, expansion, hyphen and skew characters, protrusion, expansion factors and character tags |

Font rows also cover the character map, boundary characters, glyph width, height, depth and italic correction, and the contents of kern and ligature tables. Loading or updating a font through `font.define`, `font.setfont` or `font.addcharacters` marks it for comparison. A font digest cannot certify the Lua font table, shaping callbacks, virtual commands or external font data.

Compare `boundary` and `streams` together. The digest covers pending lists (including deferred writes and PDF actions), attributes, boxes, inserts, marks, saved values, nesting, conditionals, alignments, page builder, random state, input tails, parameters, colour stacks, PDF resources, outlines and destination definitions and references. The boundary includes each allocated language's `\prehyphenchar`, `\posthyphenchar`, `\preexhyphenchar`, `\postexhyphenchar` and `\hyphenationmin`. Patterns and exceptions are assumed to match the pinned format. Loading or clearing them during recording sets bit 512. `links` summarizes the current page's destination and action tokens. Each open TeX stream has `{stream,path}` for output or `{stream,path,readAt}` for input, using a logical stream number and a byte position. Match file contents, versions, generations, positions and source suffixes separately. Compare each open source in `api.save().streams` by path, absolute line and remaining bytes. A rebase can be safe for continuing execution but unsafe for suffix reuse. For example, bookmark writes may still observe shifted `\inputlineno` values after page contents converge. Permit an output offset to move only for a verified append-only suffix.

`risks` is cumulative. Refuse reuse on unknown bits, errors, unsupported page events or untracked effects. Document and package Lua, including the host hook, can both trigger the first two bits. The recorder neither infers trust nor compares the Lua heap. Require an independently audited policy for those bits or run to the end.

|   Bit | Reason                                                                                         |
| ----: | ---------------------------------------------------------------------------------------------- |
|     1 | TeX entered Lua, including direct, deferred and function calls                                 |
|     2 | Callback registration, replacement or removal. `page.callbacks` gives names and Lua type codes |
|     4 | Reserved, formerly incomplete catcode tracking                                                 |
|     8 | Unsupported PDF action or outline reference                                                    |
|    16 | Multiple shipouts in one command                                                               |
|    32 | Pending Lua, Lua-backed literal or opaque input stream                                         |
|    64 | User-defined whatsit                                                                           |
|   128 | PDF article thread                                                                             |
|   256 | Unfinished math list or saved math state                                                       |
|   512 | New hyphenation patterns or exceptions                                                         |
|  1024 | Opaque PDF object, including external data or Lua objects                                      |
|  2048 | Unhandled node                                                                                 |
|  4096 | Unhandled whatsit                                                                              |
|  8192 | Unexpected alignment structure                                                                 |
| 16384 | Unidentified image resource                                                                    |
| 32768 | Unrecognized save entry                                                                        |

The recorder omits document-level PDF additions made through `\pdfextension catalog`, `info`, `names` and `trailer`. Use the comparison only for preview. A finished PDF needs an uninterrupted pass through close.

These 64-bit digests can collide. The comparison assumes stable fonts and external resources, fixed clocks, immutable unedited inputs and a reviewed set of primitives and callbacks. It does not account for arbitrary Lua or PDF semantics, external side effects, changes to files read later, or future observations of relocated source lines such as `\inputlineno`. Establish those conditions in the host. Preserve diagnostics separately. A match is a candidate for preview reuse, never a substitute for finishing a PDF export.

### Checkpoints and raw ABI

Keep the same instance. Save the complete linear memory initially, including the 8 MiB shadow stack. Then save every marked 256-byte block and clear the flags between captures. The linker reserves bytes 1024 through 16781311 for the flag table and padding. Flag `1024 + (address >>> 8)` belongs to the addressed block. Exclude the reservation from the image and clear it after applying patches. Reacquire `m.HEAPU8` and `marks(m)` after growth. The module can address 4 GiB, which is not a browser memory budget. Bound the entire browser to 2 GB, including history and outputs. The heap cannot shrink. Zero newly grown regions when returning to an earlier, shorter image. Include unsaved writes when undoing a branch. Extra host writes must call `m.markBytes(address,length)`.

Save `api.save()` alongside memory and a separate snapshot of mutable file contents and directory state. This metadata holds the Wasm stack pointer, live stream identities, descriptor numbers, flags, ordinary byte offsets or source versions and lines, output generations, and unfinished events. Restore memory and files first, replace source versions, then call `api.restore(saved)`. Restore the original MEMFS nodes. A close clears the descriptor on the retained stream object. The adapter reinstates it. Failed rebases invalidate the attempt. The helper provides neither persistent serialization nor a checkpoint store. Resets, errors and new instances require a fresh base.

The only mutable Wasm global is the stack pointer, accessible with `stackSave` and `stackRestore`. [marks.py](marks.py) rejects unhandled writes and mutable segments. [mark-glue.mjs](mark-glue.mjs) pins the pre-instrumentation script and covers typed stores, UTF-8, FS reads and mapped copies. Audit aliases before changing that pin. [bridge.c](bridge.c) calls `sourceLine(fd,p,capacity,reading)` (length, bit 30 for pause, −1 EOF, −2 fall back), and `event(kind,p,n,a,b,c,d)`. Pointers expire on return. Kinds 1–9 are missing spelling, callback, shipout, named link, raw action, destination, record, paragraph and page list. Kind 10 precedes the record for each open TeX stream, with `a,b,c,d` giving the stream number, descriptor, read position (−1 for output) and input flag. Strings and lists use byte lengths. Geometry uses signed scaled points. The record uses a row count and 24-byte little-endian rows of slot, flags, low, high, spelling pointer and length (six 32-bit fields). The last two rows hold the boundary and page link digests. The adapter copies all borrowed data before returning.
