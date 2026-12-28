# N1. Building the checkpoint engine

The [engine contract](../../tooling/rtex/README.md#checkpoint-engine-contract) describes the two builds, source positions, dirty memory, waits, output events and recorder limits. The app still uses its previous engine and bundle. No history store or session is in this change.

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

[Replay](../../tooling/rtex/test/replay.mjs) draws page intervals with replacement from a fixed seed. Within a selected interval it can advance to a paragraph hook before taking the snapshot. It retains one reference image, runs to the next shipout, undoes only marked memory writes, restores open streams, files and host state and repeats the advance. It compares all opened output bytes, including the partial PDF, log and caches, plus glyphs, links, destinations, lookups, callbacks and recorded values. Node also checks the whole heap against the image after applying marked blocks and independently replays the final close. This exercises rollback in the same instance. Arbitrary jumps among stored checkpoints belong to N2.

Chromium 161.0.8219.4, Firefox 162.0.1 and Playwright WebKit 27.2 each passed 16 restores in the first 48 pages of each book (144 total, six paragraph stops per book and browser). These shorter runs compare outputs without Node's whole-heap oracle. The Linux WebKit run used WPE with a launcher supplying its runtime libraries. Safari itself was not run.

Arming the next paragraph after page 1 yielded RTDL lists of 114, 420 and 592 bytes respectively and found the tag on pages 2, 2 and 3. HoTT illustrates why a wait alone cannot locate the edited lines. With `-draftmode`, FPGA produced an empty PDF and matched every list, link, destination and auxiliary digest. The backend still traverses the document. A single Node run took 13.31 seconds versus 12.98 seconds for ordinary output, so there is no demonstrated speed win. Use draft for a preview that does not need a finished PDF. A clean export still has to run through the end.

## Collecting measurements

Use absolute paths. Build with `TEXLIVE_BUNDLE` set and let `OUT` point to the build's `out` directory. `FIXTURES` is an existing directory outside the checkout. The fixture collector takes a trusted local project including its settled auxiliary inputs, with entry point `main.tex` or `hott-flat.tex`. Set `BOOK` to `fpga`, `howell` or `hott`. The books and TeX Live inputs are not redistributed here.

```sh
T=tooling/rtex/test
node "$T/prepare.mjs" "$OUT" "$FIXTURES" "$TEXLIVE_BUNDLE" "$BOOK" "$PROJECT"
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK" host
node "$T/node.mjs" "$OUT" "$FIXTURES" "$BOOK" live
node "$T/compare.mjs" "$OUT" "$BOOK"
node "$T/tag.mjs" "$OUT" "$FIXTURES" "$BOOK"
node "$T/restore.mjs" "$OUT" "$FIXTURES" "$BOOK" 334
for engine in chromium firefox webkit; do
  node "$T/browser.mjs" "$OUT" "$FIXTURES" "$engine" "$BOOK" restore 16 48
done
node "$T/browser.mjs" "$OUT" "$FIXTURES" chromium "$BOOK" speed 2
node "$T/node.mjs" "$OUT" "$FIXTURES" fpga live 0 draft
node "$T/compare.mjs" "$OUT" fpga --draft
```

The measured fixtures were already collected. Enumeration order can change the file offsets. When regenerating, compare each path and byte range independently. Recollecting HoTT this way matched all 458 inputs despite a different order. To identify them, the digests of their concatenated input bytes are below. Directory listings, environment and byte ranges are in each companion JSON file.

| Fixture | Input .bin SHA-256 |
| --- | --- |
| fpga | `2ef07e84caee734bc1bae04efc3ae7573594d28ad9e4c61a528b87467093c1e5` |
| howell | `69465775f0a7d8d8eb403a56b6686c601756c0a7d37d1b9b9ed8b2d81149bd94` |
| hott | `baf9c7ce239d36b4db21e0d79a1edf2a0596ba68ac4b18a075bb5014356f52b1` |
## Regression controls

The ordinary engine build runs [opcode checks](../../tooling/rtex/test/marks.py) and [a LuaHBTeX smoke test](../../tooling/rtex/test/smoke.mjs) without a TeX Live installation. CI runs the same build. The smoke test also exercises CRLF, bare CR, an empty nested input, no final newline, a 16,000-byte payload, refusal of overlong lines and registered reads, injected definitions, changed assignments, outline titles, referenced destinations and defined destinations.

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

## What a host may reuse

The direct Lua and callback flags were both set on page 1 of all three books, including package and host code. The recorder cannot infer whether a callback is safe. Treat these as reasons to finish the run unless the session has an independently reviewed policy. Pending nodes and the PDF prefix are comparison inputs. They do not certify that the unobserved parts of LuaTeX are equal. Use a clean export to finalize bookmarks. N2 must budget the heap, immutable inputs, JS state, file snapshots and history within the whole-browser 2 GB ceiling. These engine-only tests have no retained history and establish no memory bound for that session.

The glue audit follows the pinned [Emscripten filesystem](https://emscripten.org/docs/api_reference/Filesystem-API.html), the write pass uses [Binaryen](https://github.com/WebAssembly/binaryen) from the same SDK, and the callback and draft behavior can be checked against the [LuaTeX manual](https://www.luatex.org/documentation.html) and pinned engine source.

## Build and verification

The recipe builds the application host before applying the live changes. Its SHA-256 is still `a2021d29df5560f7c21e26ba0517e2d0bb346f801bb782c896b0f7815d88b04c`. No change to a package pin, bundle or app is required. The new engine digest is `147df3aebcfcd2499fce8583ecaa6de14e91c8ec98dbed841c5539420ee8c9d1`. The format generator pins both the clock and Node timezone. A test with `TZ=Asia/Tokyo` reproduced the UTC format digest `b5a3a0f155a2a196fecc23335676336da9b8788806ba3f0a0b029c3793019787`. Before pinning the timezone, TeX serialized a different day in the standalone dump.

The two final builds used separate empty directories. The second used the first build's extracted source archive, with the bundle supplied separately. Both passed all pinned checksums. A byte comparison of every output also matched, including the source tarball (SHA-256 `b0d70cb72ff0d26fc4e454cc8b3411b05048da900bf4ba737d1c8445e8128e28`). The toolchain images, Rust standard library and pinned crates are still external build prerequisites.

Every project list file also matched after reconstruction from the ordered shipout and closing write events, independent of the comparison against the control. Local `bun run verify:changed` selected the full suite. Formatting, lint, types, 192 test files (3,606 passed, 14 skipped), builds, both licence checks and all 251 end-to-end tests passed. Engine CI is separate. Both smoke tests are part of the local engine build.

## Timing the whole run

Linux on a Ryzen 9 8945HS, 16 logical processors, 30 GiB RAM. Node 26.15.1, Playwright 1.66.1, headless Chromium 161.0.8219.4. The benchmark runs each variant in a fresh browser and dedicated worker on loopback. It starts at the first call to TeX and stops at exit, including format loading, list traversal, output and PDF finish. It excludes network, compiling the Wasm module, mounting the files, checkpointing and the viewer. No snapshots during timing.

The control runs the existing host with the same RTDL walk, returning the binary list through a MEMFS file at an explicit wait. The marked engine also includes the live reader, native links and destinations, write events and checks for enabled recording. The recorded engine enables C tracking and decodes its rows into JS objects. The list timer brackets the Lua page traversal and the host copy. The readout timer covers the synchronous JS record callback and decoding. It excludes C work gathering and digesting values. Both are included in total time. Lua 5.3 retains its default GC pause and step multiplier of 200 and 200. The page hook does not force collection or set the more aggressive 110 and 1,000 used for earlier captures.

A preliminary alternating pair before the format timezone fix measured 7.2% overhead on FPGA, 7.8% on the thesis and 21.3% on HoTT for marking and recording combined. A background indexer was active for part of that run. On HoTT the 3.41 s increase comprised 1.27 s for the marked engine and 2.14 s for enabling recording. About 0.49 s was JS readout. The rest includes native recording and runtime variability.

The final runs used the pinned format on a quiet machine, excluding other builds and tests. CPU use sampled over three seconds before each book was 1.4%, 0.9% and 0.8% respectively. For each book, run the plain host, then the marked engine, then enable recording. Repeat in reverse order. The table uses the mean of the two complete runs, with deltas against the plain mean. The final two columns are means per page with recording enabled.

| Book | Plain (s) | Marks (s) | Increase | Marks and record (s) | Increase | List (ms) | Readout (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11.634 | 12.807 | 10.1% | 13.215 | 13.6% | 2.32 | 1.05 |
| Thesis | 21.453 | 25.165 | 17.3% | 25.210 | 17.5% | 2.10 | 1.11 |
| HoTT | 14.886 | 15.908 | 6.9% | 16.572 | 11.3% | 3.35 | 0.85 |

| Raw ms | Plain | Marks | Record | Record | Marks | Plain |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 11757 | 12951 | 13168 | 13261 | 12663 | 11510 |
| Thesis | 21985 | 25822 | 25211 | 25208 | 24507 | 20920 |
| HoTT | 14717 | 16082 | 16620 | 16524 | 15734 | 15054 |

The three means meet the 20% target. Two samples do not establish a tight upper bound, particularly for the cost of recording alone. The thesis difference between enabled and disabled is smaller than the spread between its two marked runs. Measuring key-to-page latency requires a session.

Every 500 ms an external sampler summed PSS plus SwapPss from Linux `smaps_rollup` across each Chromium process tree. Highest samples across the six runs per book were 876,695, 877,143 and 782,222 KiB respectively. The largest is about 898 MB. Sampling can miss short peaks. This includes the browser running the test page, worker, mounted fixture and engine, without the app or a history store.

## Marking choices

The linker reserves a flag area below the static data. An inlined scalar mark usually writes two adjacent flag bytes, accounting for both an unknown low address byte and the store's immediate offset. It writes four when the access can span a third block. The pass removes a following mark only for two adjacent statements with the same unmodified base local and provable coverage for every possible low byte. This leaves 110,210 scalar marks. Bulk operations mark their actual range. The pinned JS glue needs a separate pass for syscalls, string conversion, mapped copies and reads into the heap.

To rebuild the optional controls, run `sh /recipe/marks.sh all multi stack` inside the same SDK with the same mounts and PATH as the engine build, after the ordinary link. Then run `node tooling/rtex/test/browser.mjs "$OUT" "$FIXTURES" chromium fpga variants 2 70`. The plain control here is the live link before Wasm instrumentation, with JS marks and the same memory reservation. The stack experiment omits direct stores through a proven immutable frame local. It would also require saving the full 8 MiB stack. The other experiment writes flags into a separate memory.

[Web Platform DX](https://web-platform-dx.github.io/web-features-explorer/features/wasm-multi-memory/) lists multi-memory from Chrome 120, Firefox 125 and Safari 27.3, including iOS 27.3. The experimental module shipped the first FPGA page in Playwright Firefox and WebKit as well as Chromium. A WebKit test build is distinct from a shipping Safari release.

| First 70 FPGA pages in Chromium | Forward (ms) | Reverse (ms) | Mean (ms) |
| --- | ---: | ---: | ---: |
| Before Wasm marks | 3707 | 3712 | 3709.5 |
| All scalar marks | 4223 | 3974 | 4098.5 |
| Omit covered marks | 4019 | 4139 | 4079.0 |
| Separate memory, omit covered marks | 4289 | 4328 | 4308.5 |
| Omit covered and direct frame marks | 4079 | 3983 | 4031.0 |

Keep the one-memory version with covered marks removed. It added 10.0% over the unmarked live link here. The second memory added 16.1%. Leaving out direct frame marks saved only 48 ms over 70 pages, within the run-to-run variation, before charging for copying the stack at every page and paragraph. The one-memory version keeps the checkpoint operation uniform and requires no per-checkpoint full stack copy. The gain from covered marks alone is likewise small and uncertain. An earlier pair even reversed the order (3,960 ms for all marks and 4,126.5 ms with covered marks removed).
