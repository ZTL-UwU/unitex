# N1. Building the checkpoint engine

The [engine contract](../../tooling/tex-engine/README.md#engine-contract) describes the format, source positions, dirty memory, waits, output events and recorder limits. The app still uses its previous engine and bundle. No history store or session is in this change.

## Output and restore checks

These runs use the three settled, offline book fixtures with the existing TeX Live bundle `77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d`. The plain engine reads its original format. The checkpoint engine mounts a new dump under the same logical name. Both run the same Lua traversal at a fixed clock.

| Book | Pages | Links | Destinations | Node restores | Of those, inside a page |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 263 | 1,242 | 2,803 | 334 | 120 |
| Howell thesis | 177 | 1,012 | 1,005 | 334 | 197 |
| HoTT | 462 | 2,593 | 2,061 | 334 | 173 |

All 902 binary RTDL glyph lists, the final PDF and the auxiliary files in each project root matched by SHA-256. This includes the individual chapter auxiliary files, contents, figures, tables and bookmark files where present. The original engine has no native link event. Counts above come from live shipout, with zero unsupported raw actions on these books. The counts do not establish coordinate parity against a PDF reader.

| Book | Final PDF SHA-256 |
| --- | --- |
| FPGA | `a39c9c3fc2b708fdd9b9ad323d761e5e9a83fe934c88819231c713803874483a` |
| Thesis | `f3886a776c644bd32f3931091e78ba5551804dc49dad78c18172036aa6635e1d` |
| HoTT | `135f8c69d2e4cee6f635dec30614f4baad638364fcde504ad8321413bae7b7b5` |

[Replay](../../tooling/tex-engine/test/replay.mjs) draws page intervals with replacement from a fixed seed. Within a selected interval it can advance to a paragraph hook before taking the snapshot. It retains one reference image, runs to the next shipout, undoes only marked memory writes, restores open streams, files and host state and repeats the advance. It compares all opened output bytes, including the partial PDF, log and caches, plus glyphs, links, destinations, lookups, callbacks and recorded values. Node also checks the whole heap against the image after applying marked blocks and independently replays the final close. This exercises rollback in the same instance. Arbitrary jumps among stored checkpoints belong to N2.

Chromium 161.0.8219.4, Firefox 162.0.1 and Playwright WebKit 27.2 each passed 16 restores in the first 48 pages of each book (144 total, six paragraph stops per book and browser). These shorter runs compare outputs without Node's whole-heap oracle. The Linux WebKit run used WPE with a launcher supplying its runtime libraries. Safari itself was not run.

Arming the next paragraph after page 1 yielded RTDL lists of 114, 420 and 592 bytes respectively and found the tag on pages 2, 2 and 3. HoTT illustrates why a wait alone cannot locate the edited lines. With `-draftmode` all three books produced empty PDFs and matched every list, link, destination and auxiliary digest from normal output. The backend still traverses the document. An earlier pair of FPGA runs took 13.31 seconds in draft and 12.98 seconds in normal mode. These parity runs do not establish a speed benefit. Use draft for a preview that does not need a finished PDF. A clean export still has to run through the end.

## Collecting measurements

Use absolute paths. Build with `TEXLIVE_BUNDLE` set and let `OUT` point to the build's `out` directory. `FIXTURES` is an existing directory outside the checkout. The fixture collector takes a trusted local project including its settled auxiliary inputs, with entry point `main.tex` or `hott-flat.tex`. Set `BOOK` to `fpga`, `howell` or `hott`. The books and TeX Live inputs are not redistributed here.

```sh
T=tooling/tex-engine/test
node "$T/prepare.mjs" "$OUT" "$FIXTURES" "$TEXLIVE_BUNDLE" "$BOOK" "$PROJECT"
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK"
node "$T/compare.mjs" "$OUT" "$BOOK"
node "$T/tag.mjs" "$OUT" "$FIXTURES" "$BOOK"
node "$T/restore.mjs" "$OUT" "$FIXTURES" "$BOOK" 334
for engine in chromium firefox webkit; do
  node "$T/browser.mjs" "$OUT" "$FIXTURES" "$engine" "$BOOK" restore 16 48
done
node "$T/browser.mjs" "$OUT" "$FIXTURES" chromium "$BOOK" speed 2
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK" draft
node "$T/compare.mjs" "$OUT" "$BOOK"
```

These are the commands since the engine is [separate from rtex](#separate-from-rtex). Before that, `node.mjs` and `browser.mjs` also ran the plain engine. Its digests are now stored with the tests, and its times are only in this report.

The measured fixtures were already collected. Enumeration order can change the file offsets. When regenerating, compare each path and byte range independently. Recollecting HoTT this way matched all 458 inputs despite a different order. To identify them, the digests of their concatenated input bytes are below. Directory listings, environment and byte ranges are in each companion JSON file.

| Fixture | Input .bin SHA-256 |
| --- | --- |
| fpga | `2ef07e84caee734bc1bae04efc3ae7573594d28ad9e4c61a528b87467093c1e5` |
| howell | `69465775f0a7d8d8eb403a56b6686c601756c0a7d37d1b9b9ed8b2d81149bd94` |
| hott | `baf9c7ce239d36b4db21e0d79a1edf2a0596ba68ac4b18a075bb5014356f52b1` |

## Checking early stops

Use the settled inputs above and the R11 sequences named `$BOOK-edits.json` in the same directory. The SHA-256 digests of these sequences were `0714e7b1e690a613aad3d0ff4276ec87defc02d652e306a34ebcbed444a45efb` (FPGA), `c0623800657ff57619b463e8bfefabb583e061418762ffaf7711156eae683c21` (thesis) and `050762f34531e0382c1b74f87a189abb43fdeffbee3feda86bdca745187c68a9` (HoTT). Set `RUNS` to an absolute path to an empty directory outside the checkout. The PDF check needs Python with PyMuPDF 2.3. Export `PYTHON` with the path to that interpreter.

```sh
revisions=$(node "$T/edit.mjs" "$OUT" "$FIXTURES" "$BOOK" "$RUNS" plan)
for revision in $revisions; do
  node "$T/edit.mjs" "$OUT" "$FIXTURES" "$BOOK" "$RUNS" "$revision"
done
node "$T/stops.mjs" "$RUNS" "$BOOK"
```

[The sample](../../tooling/tex-engine/test/edit.mjs) takes two early, two middle and two late sites in each book (stations 1, 2, 3, 4, 6 and 7). At each site take the last four characters before deletion, the four undoing deletions and the first paragraph addition and removal. Apply the whole sequence up to each selected revision, sharing identical source trees. This gives 41 distinct complete runs per book. The ordinary unedited runs had risk mask 3 on every page (263, 177 and 462 pages respectively). No other risk occurred on any of those pages or in the 123 revision runs, and there were no unsupported page actions. For this experiment only, allow the known host and package Lua and callbacks on these fixed inputs. Without that assumption all candidates would be refused.

[The checker](../../tooling/tex-engine/test/stops.mjs) uses the old suffix to compute which names are live, including failed lookups. It always compares sparse tables and fonts and compares the boundary, stream bindings and input positions after the edit. The first qualifying boundary must precede the last page. The reference run supplies the score. Measure from the last changed page, or from the first eligible page when no page changed. Require equal page counts. To check a proposed stop, compare all following RTDL bytes, links and destinations by digest and compare [PDF page fingerprints](../../tooling/tex-engine/test/pdf-pages.py) including decoded operators, font identities, images and forms. Splice the old suffix of append and truncation events, including closing writes, onto the new prefix and compare every reconstructed file byte with the complete edited run. This is an offline test of reuse decisions. It does not simulate a session, compare all embedded font programs or establish pixel equivalence.

Comparing open inputs only by path and number of lines remaining failed a real negative control. In HoTT edit 106 the pages converged but later bookmark writes in `hott-flat.aux` still contained the previous `srcline` values. The inserted paragraph shifted them by three. Require equal absolute lines as well, even where the line reader can safely move a checkpoint to resume execution.

| Book | Typed | Deleted | Paragraphs | Within three pages | Any early stop | Wrong pages or files |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 24/24 | 24/24 | 0/12 | 48/60 (80.0%) | 48/60 | 0 |
| Thesis | 24/24 | 24/24 | 2/12 | 50/60 (83.3%) | 54/60 | 0 |
| HoTT | 24/24 | 24/24 | 0/12 | 48/60 (80.0%) | 52/60 | 0 |

Replaying the same 123 distinct revisions after the second review reproduced the complete per-edit decisions from `f6c60d8`, including all stop ordinals and reasons for refusal. All 144 typing and deletion edits qualified within three pages. Of 36 paragraph edits, two qualified that quickly, eight later and 26 never qualified. The first failed comparison on the last changed page for the 34 slow or refused cases was the input position in 24, the boundary in eight and a changed page count in two. The absolute line comparison let HoTT edit 106 stop at page 69, when the shifted input closed. It preserved the changed auxiliary prefix. In all four HoTT stops with a different auxiliary prefix the spliced final bytes matched. A general host must track files that can be read back later, including at close. The experiment checks the resulting bytes on these fixtures and does not establish when a changed prefix can be ignored in other projects.

The earlier trial scored 87%, 84% and 81% across its whole workload, which also included maths errors and page breaks. On these exact edits it scored 60, 58 and 54 out of 60. Applying those earlier stop ordinals to the new output streams gave wrong auxiliary bytes for ten of the 17 paragraph additions with a proposed stop. Four FPGA and two thesis additions produced stale `main.toc` data. Four HoTT additions produced stale `hott-flat.aux` data. Comparing page contents alone missed these effects.

I traced the first paragraph addition in each book with a diagnostic link that split the boundary digest into components. For FPGA on pages 125–131 and HoTT on pages 189–195, TeX state matched. The PDF action and resource history and destination/object table still differed. On the thesis the state matched at page 77 and absolute input positions matched at 80. The comparison already permits sparse and font state to converge after restoration, compares in-memory PDF objects by their contents and keeps file bindings independent of descriptor reuse. I kept the PDF history checks. Removing them without tracking consumers of changed auxiliary inputs and PDF objects would allow incorrect reuse. These results make paragraph reuse the remaining limitation.

## Regression controls

The ordinary engine build runs [opcode checks](../../tooling/tex-engine/test/marks.py) and [a LuaHBTeX smoke test](../../tooling/tex-engine/test/smoke.mjs) without a TeX Live installation. CI runs the same build. The smoke test also exercises CRLF, bare CR, an empty nested input, no final newline, a 16,000-byte payload, refusal of overlong lines and registered reads, injected definitions, changed assignments, outline titles, referenced destinations and defined destinations.

For negative controls I ran copies of the smoke checks with one change at a time. The pending box control used a new C link. The others changed one adapter operation in a scratch copy. Each exited with an assertion failure.

| Removed or changed operation | Failing observation |
| --- | --- |
| Restore the descriptor after close | Null descriptor in place of 5 |
| Apply the new input line delta | Nested and suspended parent messages no longer matched lines 3, 4 and 6 |
| Mark a direct source copy | Flag in the middle of a 4,000-byte read was clear |
| Increment the generation on truncation | Second contents file started at generation 1 |
| Retain the spelling of a failed lookup | Missing `absentXYZ` from the false `\ifcsname` |
| Digest the action of a pending start-link node | Saved boxes with different targets compared equal |
| Distinguish the paragraph wait | A page wait arrived where the test required a paragraph |
| Expose the document Lua bit | The hidden global assignment went unreported |
| Report callback changes | Registration and removal disappeared from the page |

I ran the new comparison and adapter assertions against `bd00719` with the old glue and continued after each failure. This exposed 110 failed assertions, including several assertions per defect. The old build equated pending writes, open and close operations, adjustments, penalties, directions, rules, local paragraphs, glyph data, math, margin kerns, unset nodes, annotations, link state and object references. It also missed the sparse and font rows, open stream bindings, random seed, saved form, colour stack, alignment preamble and page depth differences. The controls detected missing assignments on box changes, lost wait causes, URI parsing errors and a stale page after a throwing consumer. The new smoke suite also tests reused descriptors, pseudo-inputs, recursive input, repeated lines, growth during suspension and zero-length and end-of-memory bulk writes. Those stress checks do not each reproduce a failure on the earlier engine.

### Deterministic controls and the second review

The comparison tests now fix `Date.now` before creating each instance and issue `\setrandomseed 12345` in the common TeX prologue. Two independent runs of the same input must agree on all rows and the boundary. With that control, the original `\maxdepth` pair failed to distinguish the two inputs. A rule alone had not run the page builder. Setting `\vsize` and adding `\penalty0` before resetting the depth made the saved depth observable. All other existing inequality tests still passed with the fixed seed.

I used `f6c60d8` as a negative control. An image rule with index 100,000,000 trapped in the recorder. The five language settings gave identical boundaries despite writing different bytes on the following page. Replacing a previously recorded font with `font.setfont` emitted no new font row in any of the six cases. The revised engine sets risk 16384 on missing image dictionaries, compares the five values for every allocated language and emits changed glyph metrics, kern pairs and ligature programs. The tests also cover `font.addcharacters` and restoring a language setting to its prior value. Pattern and exception mutations still set risk 512.

## What a host may reuse

The direct Lua and callback flags were both set on page 1 of all three books, including package and host code. The recorder cannot infer whether a callback is safe. Treat these as reasons to finish the run unless the session has an independently reviewed policy. Pending nodes and the PDF prefix are comparison inputs. They do not certify that the unobserved parts of LuaTeX are equal. Use a clean export to finalize bookmarks. N2 must budget the heap, immutable inputs, JS state, file snapshots and history within the whole-browser 2 GB ceiling. These engine-only tests have no retained history and establish no memory bound for that session.

The glue audit follows the pinned [Emscripten filesystem](https://emscripten.org/docs/api_reference/Filesystem-API.html), the write pass uses [Binaryen](https://github.com/WebAssembly/binaryen) from the same SDK, and the callback and draft behavior can be checked against the [LuaTeX manual](https://www.luatex.org/documentation.html) and pinned engine source.

## Build and verification

The recipe builds the application host before applying the live changes. Its SHA-256 is still `a2021d29df5560f7c21e26ba0517e2d0bb346f801bb782c896b0f7815d88b04c`. No change to a package pin, bundle or app is required. The new engine digest is `e6780ba179bde994bc58a780716a119d3eb97d64e5c078d5fd6796f983471ffd`. The format generator pins both the clock and Node timezone. A test with `TZ=Asia/Tokyo` reproduced the UTC format digest `2e3cfdc7e040aa1c80b57dcf5545c870a60a90b8e7dde094aa432193428fe201`. Before pinning the timezone, TeX serialized a different day in the standalone dump.

The two final builds used separate empty directories. The second used the first build's extracted source archive, with the bundle supplied separately. Both passed all pinned checksums. A byte comparison of every output also matched, including the source tarball (SHA-256 `78311d167ae0f0f7bb0a6d835de22bc30ca22b4de428a13060b3b452d9b3e436`). The toolchain images, Rust standard library and pinned crates are still external build prerequisites.

Every project list file also matched after reconstruction from the ordered shipout and closing write events, independent of the comparison against the control. Local `bun run verify:changed` selected the full suite. Formatting, lint, types, 192 test files (3,606 passed, 14 skipped), builds, both licence checks and all 251 end-to-end tests passed. Engine CI is separate. Both smoke tests are part of the local engine build.

## Timing the whole run

Linux on a Ryzen 9 8945HS, 16 logical processors, 30 GiB RAM. Node 26.15.1, Playwright 1.66.1, headless Chromium 161.0.8219.4. The benchmark runs each variant in a fresh browser and dedicated worker on loopback. It starts at the first call to TeX and stops at exit, including format loading, list traversal, output and PDF finish. It excludes network, compiling the Wasm module, mounting the files, checkpointing and the viewer. No snapshots during timing.

The control runs the existing host with the same RTDL walk, returning the binary list through a MEMFS file at an explicit wait. The marked engine also includes the live reader, native links and destinations, write events and checks for enabled recording. The recorded engine enables C tracking and decodes its rows into JS objects. The list timer brackets the Lua page traversal and the host copy. The readout timer covers the synchronous JS record callback and decoding. It excludes C work gathering and digesting values. Both are included in total time. Lua 5.3 retains its default GC pause and step multiplier of 200 and 200. The page hook does not force collection or set the more aggressive 110 and 1,000 used for earlier captures.

### Paired check after the image, language and font fixes

Run each book once in each order with the same browser, inputs and clock. CPU usage before starting the three pairs was 1.0%, 0.8% and 0.7%. The last two columns give milliseconds per page with recording enabled.

| Book | Plain (s) | Marks (s) | Increase | Marks and record (s) | Increase | List (ms) | Readout (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11.518 | 13.002 | 12.9% | 13.503 | 17.2% | 2.35 | 1.15 |
| Thesis | 21.780 | 24.222 | 11.2% | 25.501 | 17.1% | 2.25 | 1.31 |
| HoTT | 14.934 | 16.248 | 8.8% | 17.196 | 15.1% | 3.30 | 1.00 |

| Raw ms | Plain | Marks | Record | Record | Marks | Plain |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11578 | 13183 | 13579 | 13427 | 12820 | 11457 |
| Thesis | 21947 | 24514 | 25687 | 25314 | 23929 | 21613 |
| HoTT | 15301 | 16325 | 17154 | 17238 | 16171 | 14567 |

The combined means remain under the 20% target. Compared with the earlier four runs per variant below, the recorded means rose by 1.3%, 0.3% and 1.1%. The cost of enabling recording on the marked engine moved from 554 to 502 ms, 994 to 1,279 ms and 962 to 948 ms per book. One pair cannot resolve a change of this size or attribute it to a specific fix. Peak browser samples were 858,979, 878,240 and 782,811 KiB.


I also isolated the first font record with a synthetic Lua font in Node. Page one warmed the recorder. Before page two I defined 65,535 characters, each with a width, height, depth, italic correction, kern and ligature. Page three left the font unchanged. Across six runs per build in alternating order, the median interval from the end of the page callback to entry into the record callback on page two rose from 0.679 to 2.324 ms. Page three had no font row and took 0.004 ms on the new build. This measures a deliberately large table and excludes font construction. The small one-time cost justifies retaining the detailed comparison.

### Four runs per variant before the second review (`f6c60d8`)

The paired runs used the pinned format on a quiet machine, excluding other builds and tests. CPU use sampled over three seconds before each book was 1.3%, 2.2% and 1.5% respectively. Run plain, marked and recorded, then reverse that order. Repeat once, for four complete runs per variant and 36 browser launches overall. The table uses arithmetic means and deltas against the plain mean. The last two columns are means per page with recording enabled.

| Book | Plain (s) | Marks (s) | Increase | Marks and record (s) | Increase | List (ms) | Readout (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11.515 | 12.780 | 11.0% | 13.334 | 15.8% | 2.30 | 1.16 |
| Thesis | 21.950 | 24.435 | 11.3% | 25.429 | 15.9% | 2.26 | 1.31 |
| HoTT | 14.835 | 16.044 | 8.1% | 17.006 | 14.6% | 3.28 | 0.98 |

| Raw ms | Plain | Marks | Record | Record | Marks | Plain |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA 1 | 11341 | 12786 | 13639 | 13147 | 12762 | 11585 |
| FPGA 2 | 11601 | 12727 | 12970 | 13578 | 12845 | 11531 |
| Thesis 1 | 22430 | 24677 | 25446 | 25333 | 24409 | 21925 |
| Thesis 2 | 21634 | 24090 | 25388 | 25549 | 24564 | 21809 |
| HoTT 1 | 15111 | 16143 | 17105 | 17172 | 15818 | 14600 |
| HoTT 2 | 14609 | 16127 | 17103 | 16642 | 16086 | 15018 |

All three combined means are below 20%. Enabling recording on the marked engine cost 0.55, 0.99 and 0.96 seconds respectively. JS decoding accounted for about 0.31, 0.23 and 0.45 seconds of those differences. The balance includes C work and run-to-run variation. Four observations per variant cannot bound worst-case overhead. Measuring key-to-page latency requires a session.

Every 500 ms an external sampler summed PSS plus SwapPss from Linux `smaps_rollup` across each Chromium process tree. Highest samples across the twelve runs per book were 860,459, 879,020 and 786,579 KiB respectively. The largest is about 900 MB. Sampling can miss short peaks. This includes the browser running the test page, worker, mounted fixture and engine, without the app or a history store.

## Marking choices

The linker reserves a flag area below the static data. An inlined scalar mark usually writes two adjacent flag bytes, accounting for both an unknown low address byte and the store's immediate offset. It writes four when the access can span a third block. The pass removes a following mark only for two adjacent statements with the same unmodified base local and provable coverage for every possible low byte. This leaves 110,404 scalar marks. Bulk operations mark their actual range. The pinned JS glue needs a separate pass for syscalls, string conversion, mapped copies and reads into the heap.

The following figures are from the earlier implementation at `bd00719`. The experimental build options have since been removed. The plain control here is the live link before Wasm instrumentation, with JS marks and the same memory reservation. The stack experiment omits direct stores through a proven immutable frame local. It would also require saving the full 8 MiB stack. The other experiment writes flags into a separate memory.

[Web Platform DX](https://web-platform-dx.github.io/web-features-explorer/features/wasm-multi-memory/) lists multi-memory from Chrome 120, Firefox 125 and Safari 27.3, including iOS 27.3. The experimental module shipped the first FPGA page in Playwright Firefox and WebKit as well as Chromium. A WebKit test build is distinct from a shipping Safari release.

| First 70 FPGA pages in Chromium | Forward (ms) | Reverse (ms) | Mean (ms) |
| --- | ---: | ---: | ---: |
| Before Wasm marks | 3707 | 3712 | 3709.5 |
| All scalar marks | 4223 | 3974 | 4098.5 |
| Omit covered marks | 4019 | 4139 | 4079.0 |
| Separate memory, omit covered marks | 4289 | 4328 | 4308.5 |
| Omit covered and direct frame marks | 4079 | 3983 | 4031.0 |

Keep the one-memory version with covered marks removed. It added 10.0% over the unmarked live link here. The second memory added 16.1%. Leaving out direct frame marks saved only 48 ms over 70 pages, within the run-to-run variation, before charging for copying the stack at every page and paragraph. The one-memory version keeps the checkpoint operation uniform and requires no per-checkpoint full stack copy. The gain from covered marks alone is likewise small and uncertain. An earlier pair even reversed the order (3,960 ms for all marks and 4,126.5 ms with covered marks removed).

## N1b. Early stops across inserted and removed lines

This section supersedes the absolute-line rule in [Checking early stops](#checking-early-stops) for the new engine. The [contract](../../tooling/tex-engine/README.md#deciding-what-to-keep) separates preview pages, auxiliary writes and final PDF state. The application and the plain engine still use their previous releases.

### How the decision was tested

I used the same settled inputs, clock, format recipe and original edits as N1. For each pair, [edit.mjs](../../tooling/tex-engine/test/edit.mjs) records two complete runs. [reuse.mjs](../../tooling/tex-engine/test/reuse.mjs) rewinds the old suffix, including dependencies through saved definitions and final reads. It compares the resulting live values with the new prefix. The fixtures have a single contiguous edit per comparison. Past that edit equal remaining line counts in the same open files identify the same physical suffix. A general host also has to establish byte equality.

The earliest qualifying stop must leave at least one page to reuse. [stops.mjs](../../tooling/tex-engine/test/stops.mjs) then checks all later RTDL, links, destinations and PDF page fingerprints against the uninterrupted new run. It scores a stop within three pages of the last difference as fast, counting from the first eligible boundary when the pages agree throughout. A different page count disqualifies the pair. The complete new suffix supplies the oracle and score. A live host cannot use an oracle to make its decision.

I fixed the second sequence before scoring it. It has five sites in other chapters of each book. Each gets an empty line, a split at a space and a paragraph split, each followed by its inverse. Three sites also get a label, section, footnote, figure and link and their inverses. Run the original commands above for the first sample. For the second, use a fresh results directory and set `EDITS` to an absolute output path outside the fixtures.

The figure and footnote cases can request fonts absent from the original file capture. The FPGA run needed `cmbx9.tfm`. I filled the Computer Modern and AMS font entries already listed by the fixture from the same verified bundle, in scratch copies only. The original directory listing, project files, starting outputs and edits stay unchanged. To reproduce, set `EXTRA` to an empty scratch directory and run this once per book from the repository root.

```sh
node --input-type=module - "$FIXTURES" "$BOOK" "$TEXLIVE_BUNDLE" "$EXTRA" <<'JS'
import { readFileSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { gunzipSync } from "node:zlib"
import { bundle } from "./tooling/texlive/lookup.mjs"

const [fixtures, book, folder, out] = process.argv.slice(2)
const read = path => readFileSync(folder + "/" + path)
const sha = data => createHash("sha256").update(data).digest("hex")
const version = "77fda76f861349c08c08e4b0f3874f6eb277adf9525fe95321f26cd925ba8b2d"
const tl = bundle(version, JSON.parse(read(version)).engine, read, sha, gunzipSync)
const base = fixtures + "/" + book
const meta = JSON.parse(readFileSync(base + ".json"))
const loaded = new Map(meta.files)
const parts = [readFileSync(base + ".bin")]
for (const [path, size] of meta.sizes) {
  if (loaded.has(path) || !/\/fonts\/(tfm|type1)\/public\/(cm|amsfonts)\//.test(path)) continue
  const bytes = tl.read(path)
  if (bytes.length !== size) throw Error(path)
  parts.push(bytes)
  meta.files.push([path, size])
}
writeFileSync(out + "/" + book + ".json", JSON.stringify(meta), { flag: "wx" })
writeFileSync(out + "/" + book + ".bin", Buffer.concat(parts), { flag: "wx" })
JS
```

```sh
node "$T/sample2.mjs" "$FIXTURES" "$BOOK" "$EDITS"
revisions=$(node "$T/edit.mjs" "$OUT" "$EXTRA" "$BOOK" "$RUNS" plan "$EDITS")
for revision in $revisions; do
  node "$T/edit.mjs" "$OUT" "$EXTRA" "$BOOK" "$RUNS" "$revision" "$EDITS"
done
node "$T/stops.mjs" "$RUNS" "$BOOK"
```

| Book | Second sequence SHA-256 |
| --- | --- |
| FPGA | `ced736a6d0ec0c90aa2199abc1d54a95e8ed6ee5f38d8c97b07dd9984e4303d4` |
| Howell thesis | `9add82cfaf691c8ccecb701052c2eedcaa90a2f545dcb34a7ff0431aa4aadddb` |
| HoTT | `205722955867637f2729c7548eab236d35ca02b5ce0aa81c0c53983276a6a7fd` |

### Auxiliary checks and limits

The test permits the fixture Lua and callbacks (risk bits 1 and 2) and reviewed terminal processing. A host without that policy must block. In particular, the absence of an extra shipout in the old run does not prove that code reading a changed file at close cannot ship another page. The comparison defaults to blocking on those dependencies. For these fixtures, the affected closing list writes come from LaTeX replaying chapter records after the last page. The pinned bookmark driver uses the source line for the missing-action diagnostic. Neither policy applies to arbitrary redefinitions. Only an independent finish on the edited input can supply the next pass, bookmarks or exported PDF.

[repairs.mjs](../../tooling/tex-engine/test/repairs.mjs) checks original offsets, generations, truncations and the bytes of every later page and close. For a changed bookmark record, it requires the edited file's exact hex path and applies the measured line delta to the decimal field only. It independently reconstructs changed list page numbers from ordered `\@input` and `\@writefile` records. It rejects a second difference in the same record and compares the entire reconstructed file set byte for byte. The repair code is a test oracle. The host can discard the provisional writes and finish during idle time.

### PDF state audit

I checked the pinned LuaTeX manual against the dispatchers in `tex/textoken.c`, `tex/extensions.c` and `lua/lpdflib.c`, and the register ranges in `pdf/pdftables.h`. The groups below cover the top-level subcommands and Lua setters. A boundary difference blocks preview reuse even when no later command explicitly reads the setting. For example, the writer applies inherited `pagesattr` at close. A changed `/Rotate` can affect every page without changing a single RTDL list.

| Interface | Names | Comparison |
| --- | --- | --- |
| `\pdfvariable` | `decimaldigits imageresolution pkresolution uniqueresname majorversion minorversion pagebox inclusionerrorlevel ignoreunknownimages gamma imageapplygamma imagegamma imagehicolor imageaddfilename inclusioncopyfonts gentounicode pkfixeddpi omitcidset omitcharset omitmediabox linking omitprocset` | Boundary includes the register values and settings cached by the backend |
| `\pdfvariable` | `horigin vorigin threadmargin destmargin linkmargin xformmargin pageattr pageresources pagesattr xformattr xformresources pkmode` | Boundary includes all six dimensions and these token lists |
| `\pdfvariable` | `compresslevel objcompresslevel recompress omitinfodict suppressoptionalinfo ptexprefix trailerid` | `pdfFinal` and ordinary register dependencies on reads |
| `\pdfextension` | `literal lateliteral save restore setmatrix` | Pending node lists in the boundary. Refuse unaudited literals and transformations |
| `\pdfextension` | `colorstack linkstate startlink endlink dest` | Active stacks, link state, pending actions and destination trees in the boundary. Keep the shipped page's own links and destinations |
| `\pdfextension` | `annot obj refobj` | Content in pending references and object layout, with last-number keys. Refuse unsupported annotations, file-backed and unreviewed raw objects |
| `\pdfextension` | `thread startthread endthread` | Refuse reuse for pending threads or active thread state |
| `\pdfextension` | `outline catalog info names trailer includechars` | `pdfFinal`, including open actions and explicit font character inclusion |
| `\pdfextension` | `mapfile mapline glyphtounicode fontattr` | Ordered map and glyph operations in the boundary, PDF font attributes in the font row. Check the underlying files separately |
| `\pdffeedback` | `lastlink retval lastobj lastannot` | Individual counters and layout where a number identifies an object |
| `\pdffeedback` | `xformname fontname fontobjnum pageref fontsize colorstackinit` | Object layout for numbered references, font row for size, boundary for the new colour stack |
| `\pdffeedback` | `creationdate version revision` | Fixed clock and pinned engine |
| Lua `pdf` | `setpageattributes setpagesattributes setpageresources setxformattributes setxformresources` | Boundary compares registry strings by length and bytes, separately from the TeX token lists |
| Lua `pdf` | `setdecimaldigits setpkresolution setmajorversion setminorversion setorigin setimageresolution setthreadmargin setdestmargin setlinkmargin setxformmargin setinclusionerrorlevel setignoreunknownimages setgentounicode setomitcidset setomitcharset setomitmediabox setomitprocset settypeonewidemode` | Boundary includes the corresponding registers, backend settings and Type 1 mode |
| Lua `pdf` | `setfontattributes` | Dirty font row including the PDF attribute string |
| Lua `pdf` | `setcatalog setinfo setnames settrailer settrailerid setforcefile` | `pdfFinal`. Reading document strings back in Lua also makes key `0x80040009` live |
| Lua `pdf` | `setcompresslevel setobjcompresslevel setrecompress setsuppressoptionalinfo setomitinfo setptexprefix` | `pdfFinal` and ordinary register dependencies on reads |
| Lua `pdf` | `includeimage includefont` | Not recorded. A host must run to the end if any Lua code can call them |

Lua map, colour stack and character inclusion calls share the corresponding state above. Reading the object type, maximum number or written and dropped counts and reserving a number require the layout. The layout includes written status for each object. Lua object construction and annotation registration raise a risk. Other Lua effects, including handles stored in Lua tables and arbitrary callbacks, require the host's separate policy. None of these digests certifies an exported PDF.

### Negative controls

The [smoke suite](../../tooling/tex-engine/test/smoke.mjs) runs the same comparison on small TeX jobs. For each blocked pair it removes the relevant read or dependency mask, removes the later file read, or substitutes the matching boundary digest, then asserts that the otherwise forbidden stop would pass. For a file-only refusal it removes the write and closing dependencies and requires the false equality. These are trace mutations. The destination and pending-link controls remove the whole boundary comparison on jobs differing in the targeted field. They do not rebuild a different C engine per field.

The pairs cover raw and macro-expanded `\inputlineno`, escaping and restored definitions, log-only reads, a deferred write, readback, descriptor reuse, parent and child files, Lua input and saved nest lines, SyncTeX, a disappearing destination, a pending versus shipped link, object references and last-object reads. A changed outline title affects the final digest alone. Existence tests and comparison with a primitive leave a fresh resource wrapper opaque. Comparing two macro bodies or expanding `\meaning` exposes its digits. A changed title in a list entry and a changed bookmark payload are separate negative checks.

For the last review I ran the added guards against the earlier `9f0b148b` engine from `afebf3e`, logging mismatches in place of stopping at the first assertion. It missed 19 checks. The first eight were inherited rotation, five Lua page and form settings, the final metadata digest and a subsequent Lua metadata read. Three more exposed a resource number through width scanning, digit expansion after a sign and a macro testing expanded digits with `\ifodd`. The earlier engine also missed `pdf.getnofobjects()`. The other seven were Lua inside a message, log or deferred write, a saved macro expanded for Lua, a line deciding whether a write runs Lua, and both immediate assignment primitives. The simple direct `\ifodd` test was already guarded. Direct resource consumption, identical attributes, unobserved metadata and a plain diagnostic remain eligible. A synthetic row checks both directions of the missing-key comparison, including after rewinding over a later assignment of a nonzero value.

### Line numbers inside expansion

Two changes followed the last review. The first undoes a cost, the second closes a hole.

The review had asked for a page read whenever a conditional tests a line number inside a write, because the old run cannot show the effects of a branch it skipped. `bookmark` makes such a test for every entry: `\expandafter\ifx\csname BKM@srcline\endcsname\@empty`. With that rule, HoTT stopped later on 8 original and 28 held-out edits, and the original sample fell from 28 to 24 fast paragraph edits. The test cannot depend on the line, because `\BKM@srcline` always holds digits. The engine now recognizes this case where the macro is defined. TeX appends the result of a direct `\the` in an `\edef` body without scanning it again, so nothing can remove those digits. Knowing only that the macro depends on a line is not enough. An engine built with that shorter rule passed over nine cases of the smoke suite, such as `\edef\x{\expandafter\gobble\the\inputlineno}`, which is empty on line 5 and `2` on line 12.

The hole was older. The recorder followed a line number only up to the moment when its digits became ordinary tokens. This job let the checker keep a page that depends on whether the line number is odd:

```tex
\def\check#1.{\ifodd#1 \directlua{tex.count[0]=12}\fi}
\immediate\write1{\expandafter\check\the\inputlineno.}
\shipout\hbox{\vrule width 1pt height \count0 pt}
```

The same worked with `\expandafter\ifodd`, through a macro, in `\expanded`, with an `\edef` macro that contains `\check`, in `\message`, and in an `\edef` that is never used. A read now stays confined only if its digits go straight into the text, as [the contract](../../tooling/tex-engine/README.md#recording) says. The smoke suite has 21 such patterns in each of a write, a message and an `\edef`. The engine before this change passed over 18 of them in each place. Thirteen of those let a macro or test take the digits. The other five are harmless reads that the rule doesn't tell apart, such as `\number\inputlineno`. Direct reads, `\on@line` and the test of `bookmark` stay confined. Neither book sample lost a stop to this change.

### Original sample

| Book | Typed fast | Deleted fast | Paragraphs fast | All fast | Any early stop | Suffix writes reusable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 24/24 | 24/24 | 12/12 | 60/60 | 60/60 | 48 |
| Howell thesis | 24/24 | 24/24 | 10/12 | 58/60 | 60/60 | 54 |
| HoTT | 24/24 | 24/24 | 6/12 | 54/60 | 58/60 | 48 |
| Total | 72/72 | 72/72 | 28/36 | 172/180 | 178/180 | 150 |

No proposed stop missed a changed page, link or destination, or left an unexplained auxiliary byte. Of the 28 stops that withheld writes, eight FPGA and four thesis edits needed list corrections. Eight HoTT edits needed bookmark source-line corrections. The remaining eight were conservative refusals with matching bytes. HoTT 106 changed through page 42 and stopped at 43. Eleven later pages wrote shifted source lines. FPGA and thesis 106 stopped at 33 and 27 respectively, one page after the last change in each case.

| Book | Edit numbers | Last change | Stop | What prevented an earlier stop |
| --- | --- | ---: | ---: | --- |
| Thesis | 127, 128 | 149 | 162 | Boundary, then level 2 line dependency, including a caption line macro |
| HoTT | 127, 128 | 362 | 379 | Three differing boundaries, then level 2 line dependencies propagated through environment definitions |
| HoTT | 234, 235 | — | None | Page count changed between 462 and 464 |
| HoTT | 321, 322 | 224 | 228 | Input position, then incoming `\count364` (slot 333814) differs until page 228 |

The original 2/36 paragraph result included the absolute source positions and PDF history. Saving line dependencies now lets the old suffix determine whether a shifted definition is observable. Preserving exact type tests for resource wrappers also matters. Counting an existence test as reading the wrapped number delayed FPGA 106 until page 162 in a development build.

### Held-out sample

The sequence used 31 distinct revisions per book. Counts include insertions and their inverses. No stop missed a changed page, link or destination, or left an unexplained auxiliary byte. Of 112 stops, 50 certified reusable suffix writes. Two needed FPGA list corrections and 28 needed HoTT bookmark corrections. The other 32 withheld writes conservatively. The checker treats a file closing between the edit and the next shipout as a miss when it cannot establish a first eligible boundary.

| Fast within three pages | FPGA | Thesis | HoTT | All |
| --- | ---: | ---: | ---: | ---: |
| Empty line | 8/10 | 8/10 | 4/10 | 20/30 |
| Split or join line | 8/10 | 8/10 | 4/10 | 20/30 |
| Split or join paragraph | 6/10 | 8/10 | 2/10 | 16/30 |
| Label | 2/6 | 0/6 | 6/6 | 8/18 |
| Section | 0/6 | 0/6 | 0/6 | 0/18 |
| Footnote | 0/6 | 0/6 | 0/6 | 0/18 |
| Figure | 0/6 | 0/6 | 0/6 | 0/18 |
| Link | 6/6 | 6/6 | 6/6 | 18/18 |
| All fast | 30/60 | 30/60 | 22/60 | 82/180 |
| Any early stop | 42/60 | 30/60 | 40/60 | 112/180 |

Each row below includes both directions. The reason is the observed blocker at the three-page limit, or the reason that limit was unreachable. A boundary mismatch is a difference in the combined live digest or stream bindings. Its individual components are not distinguishable in this trace. Slot 333594 is `\count144` in this build.

| Book | Edit numbers | Stop | Reason |
| --- | --- | ---: | --- |
| FPGA | 5–6 | 64 | Live `\@failedlist` after the paragraph split |
| FPGA | 17–20 | 73 | Level 2 line dependency |
| FPGA | 21–22 | 73 | Boundary |
| FPGA | 29–30, 51–52 | 131, 217 | Live `\count144` after a label |
| FPGA | 9–12, 31–34, 55–56 | None | Boundary after section or footnote edits |
| FPGA | 13–14, 35–36, 53–54, 57–58 | None | Final page changed |
| Thesis | 7–8, 29–30, 51–52 | None | Live `\count144` after a label |
| Thesis | 17–22 | None | Edit at line 327 of `ch_altro.tex`. The last shipout with it open had read only 323 lines |
| Thesis | 9–10, 13–14, 31–32, 35–36, 57–58 | None | Final page changed |
| Thesis | 11–12, 33–34, 53–56 | None | Boundary after section or footnote edits |
| HoTT | 1–6, 45–50 | 104, 346 | Boundary and intervening level 2 line dependencies |
| HoTT | 39–44 | 263 | Level 2 line dependency |
| HoTT | 21–22 | None | Page count changed between 462 and 464 |
| HoTT | 9–10, 31–32, 53–54 | None | Final page changed |
| HoTT | 11–14, 33–36, 55–58 | None | Boundary after footnote or figure edits |

### Build, output and restores

Two empty build directories with the pinned source archives and the bundle above produced identical `out/` trees, checked by recursive byte comparison. Both builds passed both smoke suites, format and package checksums, and the store instrumentation tests (110,733 scalar marks). The [recipe pins](../../tooling/tex-engine/checksums.txt) cover the package and modules. The [format pin](../../tooling/tex-engine/format-checksum.txt) covers the standalone dump.

| Artifact | SHA-256 |
| --- | --- |
| Unchanged host.wasm | `a2021d29df5560f7c21e26ba0517e2d0bb346f801bb782c896b0f7815d88b04c` |
| live.wasm | `b464069ead7e27e25bf002b66daa1a3d1dbf87f7aa52a283b30feaef48136f59` |
| live.mjs | `a5dc0ece5b08333407a0caec185f92000b00f61a03e2c8eab9e06baa20a0a8f4` |
| live-lualatex.fmt | `27c5797655fe4e08ab73aad1f8c8f2b1b799d98a3b7ecc9e87a0a93be5005a8a` |
| 0.0.11-unitex.6 package | `ccf8b9a46a5d93a4dcaa6bafc96271619f5b056d2419cf4e8d0ff9af6a0cab8d` |
| Source archive | `a8fbdcd7a70f99008466dde4f142b1f468ae9128d96c88af30e9e52b07b3a24c` |

All 263 FPGA, 177 thesis and 462 HoTT lists matched the plain build. The final PDF hashes agree with the opening table and all compared auxiliary files matched. Draft mode matched the live lists, links, destinations and non-PDF outputs. Paragraph tags arrived on pages 2, 2 and 3 respectively. Each book passed 334 whole-heap Node restores, including 120, 197 and 173 paragraph waits. Every number in this section, both samples and the timing below come from this engine. Replay also compares auxiliary reads and closing writes, status and tail events. Chromium 161.0.8219.4, Firefox 162.0.1 and Playwright WebKit 27.2 each passed 16 restores in the first 48 pages of each book, 144 in total, six of them inside a paragraph per run.

### Paired Chromium measurements

I used the same fixed inputs, fresh browsers, dedicated workers and timing interval as N1. Each book ran in both orders twice with both machine locks held, for four runs per variant. CPU is the three-second sample before the block. Increases compare arithmetic means with the plain mean. I repeated the complete block once for each book over 20% and kept both sets of observations.

| Book | CPU | Plain (s) | Marks (s) | Increase | Marks and record (s) | Increase | List (ms/page) | Readout (ms/page) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 4.4% | 11.774 | 13.129 | 11.5% | 14.171 | 20.4% | 2.43 | 1.19 |
| FPGA repeat | 2.5% | 11.962 | 13.487 | 12.7% | 14.421 | 20.6% | 2.46 | 1.19 |
| FPGA combined | — | 11.868 | 13.308 | 12.1% | 14.296 | 20.5% | 2.45 | 1.19 |
| Thesis | 3.1% | 22.412 | 26.345 | 17.5% | 27.413 | 22.3% | 2.34 | 1.37 |
| Thesis repeat | 4.2% | 22.552 | 26.303 | 16.6% | 27.720 | 22.9% | 2.36 | 1.38 |
| Thesis combined | — | 22.482 | 26.324 | 17.1% | 27.567 | 22.6% | 2.35 | 1.38 |
| HoTT | 2.8% | 15.876 | 17.105 | 7.7% | 18.386 | 15.8% | 3.66 | 1.03 |

| Raw ms | Plain | Marks | Record | Record | Marks | Plain |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11833 | 13034 | 14011 | 14305 | 13169 | 11792 |
| FPGA | 11708 | 13163 | 13981 | 14386 | 13148 | 11762 |
| FPGA repeat | 11978 | 13497 | 14288 | 14372 | 13449 | 11971 |
| FPGA repeat | 11973 | 13542 | 14643 | 14380 | 13459 | 11926 |
| Thesis | 22169 | 26258 | 27400 | 27013 | 25715 | 22213 |
| Thesis | 22294 | 26725 | 27244 | 27995 | 26680 | 22971 |
| Thesis repeat | 22788 | 26704 | 27755 | 27822 | 26446 | 22548 |
| Thesis repeat | 22822 | 26367 | 27739 | 27565 | 25695 | 22050 |
| HoTT | 15901 | 17051 | 18326 | 18679 | 17341 | 15842 |
| HoTT | 15823 | 16822 | 18253 | 18285 | 17205 | 15937 |

HoTT is within the aim of 20%. FPGA with 20.5% and the thesis with 22.6% are not, and both of their blocks are above it. The two changes to line numbers are not the reason: the thesis also measured 22.3% on the engine before them (`3930aa46`), in one pair per variant right after the runs above. N1's 17% came from an engine that recorded no line reads, page settings or live PDF state.

On `3930aa46` I also split the cost of FPGA in Node, with three runs per variant. The plain engine took 11.7 s. The changed sources without marks or recording added 0.3 s, the marks on every write 1.05 s, and recording 0.9 s. A profile with function names shows recording spread over many functions. The largest are the digests of sparse tables (0.16 s), token lists (0.08 s) and destination trees (0.06 s), and decoding the rows and their names in JavaScript (about 0.15 s).

What could help, in this order:

1. Keep a page's rows as raw words, and decode them and their names only when a comparison needs them. This needs no engine change. The readout takes 1.0 to 1.4 ms per page.
2. Update the digests of the destination trees and sparse tables when they change, instead of walking them on every page.
3. Leave out more marks. N1 found little to gain from stack frames, so this needs a different idea.

### Verification

`bun run verify:changed` selected the full suite and passed: formatting, lint, types, 192 unit test files (3,606 passed, 14 skipped), all builds, both licence checks and all 251 end-to-end tests. The engine's own smoke tests are part of the two clean builds.

## Separate from rtex

The engine now has a recipe of its own in [tooling/tex-engine](../../tooling/tex-engine/README.md). Building, testing and publishing it needs nothing of realtime-tex, `tooling/rtex`, `@unitex/rtex-engine` or `packages/compiler-rtex`. `tooling/rtex` and its workflow are as before N1. The sections above keep their numbers and the names of files that they were measured with. `live.wasm` is now `luatex.wasm`.

What changed:

- **Recipe.** It downloads TeX Live's source and one container. The two patches are one, against TeX Live, and LuaTeX is built and linked once. There is no fork, no Rust, and no `host.wasm`, `core.wasm` or `hash.wasm`.
- **Package.** `@unitex/tex-engine` 0.1.0 has its own checksums, notices, source archive and workflow. It is not released, and nothing depends on it.
- **Page lists.** The three Lua files of realtime-tex are now `page-list.lua`, `page-list-walk.lua` and `page-list-fonts.lua`, with its MIT notice. Math owners, settings from the environment, tags of paragraphs and units, the cache of pictures and lists as Lua tables are gone.
- **Format.** The dump reads the TeX files of the bundle without the engine that made the bundle's own format.
- **Tests.** The books are compared with digests in [test/expected](../../tooling/tex-engine/test/expected) instead of `host.wasm`. They come from N1b's engine, its scripts and the original Lua code. [A new test](../../tooling/tex-engine/test/lists.mjs) lists boxes with every kind of node, because the books do not have them all. [Another](../../tooling/tex-engine.test.ts) fails if the folder names rtex again.

| Artifact | SHA-256 | Compared with N1b |
| --- | --- | --- |
| luatex.wasm | `b464069ead7e27e25bf002b66daa1a3d1dbf87f7aa52a283b30feaef48136f59` | The same bytes |
| lualatex.fmt | `27c5797655fe4e08ab73aad1f8c8f2b1b799d98a3b7ecc9e87a0a93be5005a8a` | The same bytes |
| luatex.mjs | `9f73f569c7a6b3d7e683a358242bf3977f325ed3988b5f4290ed3ffe796133e8` | Differs only in the name `luatex.wasm`, which it has twice |
| tex-engine-0.1.0.tgz | `edd226cffdd76e54c126d02fe0cadb67684f6302ae62e4f3363f7d3bbd10ca5a` | New |

Two builds in empty folders gave identical `out/` folders, one with a downloaded source and one with a copy. A third, from the unpacked source archive, gave the same again, including the archive itself. With the name in `luatex.mjs` changed back, the script has the checksum of `live.mjs`.

All 902 page lists of the three books, their links, destinations, auxiliary files and PDFs match the digests of N1b, in normal and draft mode. The lists of the 24 boxes in the new test are the same with the original Lua files. Each book passed 334 whole-heap restores in Node, with 120, 197 and 173 paragraph waits as before, and 16 restores in the first 48 pages in Chromium. Paragraph tags have the same pages and sizes. The first edit sample of FPGA gave the same 60 decisions as N1b, line by line. The other two books, the second sample and the timing were not repeated, because the engine's bytes and the lists are equal.

Still shared with the rest of the repository, and not part of rtex: the TeX Live files with [their reader](../../tooling/texlive/lookup.mjs), and the format of page lists in [compiler-api](../../packages/compiler-api/src/display-list/format.ts).

Left for later, because it changes the engine or its script:

- Nothing of ours needs `_host_sync_files`, which rereads open files from the file system. `startAgain` and `beforeStart` run the engine twice in one instance, which only [run.mjs](../../tooling/tex-engine/test/run.mjs) uses.
- LuaTeX itself gives Lua the word `data` instead of the text of a PDF literal that TeX made, because of a repeated condition in `lnodelib.c`. The viewer ignores the text of literals so far. Drawing them needs a fix there.

`bun run verify:changed` selected the full suite and passed: formatting, lint, types, 193 unit test files (3,608 passed, 14 skipped), all builds, both licence checks and all 251 end-to-end tests. The workflow itself has not run yet, because the branch is not pushed.

## 0.2.0. Deciding whether a run may stop after Lua

A package list alone missed two real changes to page four of a five-page article. TeX can assemble the name of a primitive, alias it and save a Lua global on page two. It can also add code to an existing LaTeX callback on page one without registering another engine callback. [Both tests](../../tooling/tex-engine/test/article.mjs) now refuse reuse from the first changed chunk through close. They still produce different PDFs for different words. Replaying the ordinary article against its fixed test allowlist leaves all three new bits clear. The product policy is separate work.

### Coverage and limits

In the pinned Lua 5.3 sources, `ldo.c` has the only calls to the text parser and binary undumper, both inside the protected parser. Its only caller is now `lua_loadkind` in `lapi.c`, also the implementation of `lua_load`. The [patch](../../tooling/tex-engine/luatex.patch) marks the origin at each C entry and forwards blocks as the parser consumes its reader. It asks once per attempt, including failed parses, before returning a function. This covers file loaders, nested readers, C buffers, expanded TeX, delayed nodes, virtual fonts and bytecode registers. A function already in a callback or slot comes from the pinned runtime, the pinned format or a previous load. Dumping a function creates data. Loading the result checks it again. The [contract](../../tooling/tex-engine/README.md#lua-loads) describes the bytes, caller frames and cache.

An absent or negative decision sets 131072 in linear memory. Lua PDF image or font inclusion sets 262144 even with a positive decision. TeX error history sets 524288, including errors after which TeX keeps going. Heap restoration restores these flags. Closing reads stay at the old boundary. A second signal after Lua finalizers updates the closing mask. Bits 1 and 2 retain their old meanings. [The load tests](../../tooling/tex-engine/test/lua.mjs) exercise each path, a restore across refusal, code loaded at close, forged source labels and the two-frame limit.

This argument assumes pinned code, immutable reviewed inputs, no external native modules and a policy that refuses everything outside its review. It covers compilation. Functions can keep data across pages without another load. A review must follow callbacks and other stored functions, mutable state, input supplied by TeX, generated cache files and code returned to TeX. Approval cannot follow from the name of a file or from seeing the same callback registrations. In the initial survey, string escaping was frequent and plot state persisted within axes. The latter deserves a separate check of the lifetime of the axis before admitting those forms.

### Review surface

The survey counts protected parser attempts on one settled pass per book and the final clean pass per small document. Startup belongs to page one. Each later bucket starts at the preceding shipout. Tail covers the rest, including the entire run when there was no page. Distinct counts compare payload bytes. Forms are estimates from normalizing strings and numbers, unsuitable for accepting a chunk.

| Input | Pages | Loads | Distinct | First | Later total | Largest later page | Tail |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| article | 10 | 360 | 286 | 273 | 85 | 15 | 2 |
| beamer | 4 | 352 | 264 | 275 | 75 | 27 | 2 |
| biber | 1 | 243 | 243 | 243 | 0 | 0 | 0 |
| bibtex | 1 | 256 | 250 | 254 | 0 | 0 | 2 |
| cjk | 1 | 4193 | 451 | 4192 | 0 | 0 | 1 |
| errors | 1 | 227 | 227 | 227 | 0 | 0 | 0 |
| floats | 5 | 230 | 230 | 230 | 0 | 0 | 0 |
| fpga | 263 | 5133 | 3412 | 357 | 4774 | 182 | 2 |
| hott | 462 | 6923 | 3300 | 240 | 5875 | 256 | 808 |
| howell | 177 | 31612 | 11442 | 403 | 31207 | 6786 | 2 |
| include | 3 | 232 | 232 | 232 | 0 | 0 | 0 |
| index | 3 | 234 | 234 | 231 | 3 | 3 | 0 |
| line | 1 | 227 | 227 | 227 | 0 | 0 | 0 |
| math | 2 | 255 | 252 | 255 | 0 | 0 | 0 |
| missing | 0 | 219 | 219 | - | 0 | 0 | 219 |
| tikz | 3 | 232 | 232 | 232 | 0 | 0 | 0 |

The books have 52 inline forms and 72 file hashes. With the other examples except CJK, that becomes 57 and 76. CJK adds 54 forms and 20 files. Keep it on full runs pending review of the additional packages, especially the callbacks and persistent state of Japanese typesetting. No form, package or generated cache is approved here.

In every book, 154 loads came through the general `load` wrapper in `lualibs-basic-merged.lua`. Its name alone cannot identify a safe generator. The second frame exposes calls from `lualibs-extended-merged.lua` at lines 532 and 534 and the database loader in `luaotfload-database.lua`. For 76 loads the wrapper had replaced its caller in a tail call. All 76 were binaries, with the same 76 hashes in every non-CJK sample. A policy could pin the exact reviewed outputs here. A new binary must fail closed. Another path in `fontloader-basics-gen.lua` at line 361 compiles cache data. Its provenance must be checked independently. The bytecode register had one payload hash across all 16 inputs.

### Output and timing

Compared to 0.1.0 on the same fixtures, all 902 page events including the exact page lists, links, destinations and auxiliary writes matched. So did the records, closing reads, final writes and tail events, masking only the three new bits. The independent normal and draft tests used the original fixture prefixes, verified by the input hashes in `test/expected`. All output digests including the normal PDFs matched. Paragraph tags appeared on pages 2, 2 and 3 of FPGA, the thesis and HoTT. Node passed 334 whole-heap restores per book, including 120, 197 and 173 paragraph waits respectively. Chromium passed 16 restores per book in the first 48 pages, including six paragraph waits in each.

The host test used the optional cache with a constant positive decision on these fixed inputs. It called that policy 3,412 times for 5,133 FPGA chunks, 12,055 for 31,612 thesis chunks and 3,300 for 6,923 HoTT chunks. Even the 6,786 loads on page 64 of the thesis went through the bridge. Time inside the cached decision function totalled 18, 78 and 27 ms respectively in instrumented Node runs. These figures include clock and cache overhead and exclude copying bytes and any subsequent package review. Whole-run timings include the bridge and copies.

| Whole run in Chromium | Runs each | Without record, 0.1.0 → 0.2.0 | With record, 0.1.0 → 0.2.0 |
| --- | ---: | ---: | ---: |
| FPGA | 4 | 13.8 → 13.2 s (−4.5 %) | 14.5 → 14.6 s (+0.6 %) |
| Thesis | 4 | 25.3 → 24.9 s (−1.4 %) | 26.1 → 26.6 s (+1.9 %) |
| HoTT | 2 | 16.3 → 15.8 s (−3.2 %) | 17.1 → 16.8 s (−1.3 %) |

Means, with the two versions in alternating order. Single runs of the same engine differ by up to 14 %, so this only shows that the cost is not large. The first two runs of FPGA and the thesis with the record gave +2.6 % and +2.9 %, above the goal of 2 %, and were therefore repeated in the opposite order. The table has all of them. They ran before the last changes below, which add no work to a load.

### Errors, and what a review found

A review confirmed that every load passes the one place, and found that `error_count` was not compared: two runs with an equal `boundary` could end differently, because TeX gives up at 100 errors within a paragraph. `boundary` now has it, and the interaction mode. Records also count the errors so far. With both, one mistake in a document does not have to stop reuse everywhere, see [After an error](../../tooling/tex-engine/README.md#after-an-error).

Also changed after the review: a function that the garbage collector interrupted is no longer named as the caller of a finalizer's load, `loadfile` without a name is not a `file`, and `\luabytecode` sets bit 1. All 902 page events, the records apart from `boundary` and `errors`, and the writes equal those of the build before these changes. 334 restores per book passed again in Node. The format has the same bytes.

### After publication

The [engine](../../tooling/tex-engine/checksums.txt) and [format](../../tooling/tex-engine/format-checksum.txt) must change together. Update the root catalog's download tag and filename to `tex-engine-0.2.0` and `tex-engine-0.2.0.tgz`, then regenerate `bun.lock`. In `packages/compiler-tex/src/pinned.ts` update `engineVersion`, `engineHash` and `formatHash`. Keep the TeX Live manifest. Replace the old format object in `packages/compiler-tex/test/texlive` with the new format named by its SHA-256 and serve the same object at the new format URL. Update the release link, source archive name and embedded engine notices in `packages/compiler-tex/THIRD_PARTY_NOTICES.txt`. Adopt the new load policy before allowing either Lua bit. Page scheduling, shifted page numbers and idle verification remain driver work.
