# S5 — Live Typst in Chromium

**Pin @myriaddreamin/typst.ts, typst-ts-web-compiler and typst-ts-renderer
to 0.8.0-rc4.** It matched the installed Typst 0.15.1 CLI version and drew edits
faster in both documents. Only rc4 should list 0.15.1 in `probe().provides`. Use rc4's cache eviction. Without it, the long
document ended at 182 MiB of WASM memory. With it, 49 MiB.

| Measurement | 0.7.0 | 0.8.0-rc4 |
| --- | --- | --- |
| Typst from PDF | 0.14.2 | 0.15.1 |
| Compiler raw / gzip MB | 28.385 / 10.849 | 30.230 / 11.047 |
| Renderer raw / gzip MB | 1.069 / 0.369 | 1.391 / 0.503 |
| Compiler start, short runs | 304–324 | 316–326 |
| Renderer start, short runs | 23–26 | 28–32 |
| 1 page, first draw | 109.8–112.3 | 106.7–107.3 |
| 1 page, edit median / p95 | 8.9–9.5 / 12.8–13.2 | 4.7–4.8 / 6.4–6.9 |
| 1 page, MiB first → last | 14.4 → 18.6 | 15.0 → 19.2 |
| 100 pages, first draw | 263–282 | 270–290 |
| 100 pages, edit median / p95 | 19.6–20.25 / 22.5–23.9 | 16.1–16.4 / 17.9–19.3 |
| 100 pages, MiB first → last | 39.2 → 170.2 | 35.1 → 181.9 |
| 100 pages with eviction, median / p95 | unavailable | 16.4–18.0 / 18.6–19.3 |
| 100 pages with eviction, MiB first → last | unavailable | 35.1 → 49.4 |

[Prototype](https://github.com/ZTL-UwU/unitex/tree/s5-prototype/s5),
23 December 2026. Linux, headless Chromium 161.0.8219.4, fresh process per run.
Sizes sum WASM and generated JS separately gzipped at level 9, excluding fonts and
the harness. Start measures module import through builder completion on local
Playwright routes, including Libertinus Serif Regular and Bold and NewCMMath Regular. It excludes worker launch.

Timing ranges are in ms across three runs. Memory was identical across repeats.
Each page had a heading and 200 lorem words. I changed the three-digit counter
on page one 200 times in sequence. Timings cover posting the source, diagnostics,
incremental compilation, return, merge, first-page canvas draw at 1 px/pt and
one-pixel readback. No compositor wait. Memory sums both WASM buffer capacities
after the first draw and edit 200. It excludes JS, canvas and process overhead.
The last 100-page delta was 3,476 bytes on both, down from about 149 kB initially.

One-minute load at start, in run order (stable then rc4 for each pair of series).

- Short runs 5.57, 5.42, 6.61 and 5.93, 10.60, 7.73.
- Long runs 5.93, 5.24, 7.51 and 5.77, 4.89, 11.82.
- Long rc4 with `evict_cache(10)` after each build 5.63, 9.86, 11.03.
  The JS wrapper calls this `evictCache`. The other series used no explicit eviction.
- Size runs 4.40 and 4.26. Samples 9.99 and 7.73. Packages 4.82 and 11.03.
- Without CJK 5.06 and 7.55. Vector order 9.23 and 10.47. Stop 6.32 and 28.72.

## C7 implementation

- Keep one compiler and incremental server per dedicated worker. Map project bytes under `/`.
  Freeze each revision with `snapshot("/", "/main.typ")`. Call `world.compile(0, 3)` for
  full diagnostics, then `world.incr_compile(state, 3)` on that world. Free it afterwards.
  Both versions omit warnings from successful incremental results alone.
  See the [stable](https://github.com/Myriad-Dreamin/typst.ts/blob/61cd6bdf5c08f508ce63406f58a92b0971ee84b8/packages/compiler/src/lib.rs)
  and [rc4](https://github.com/Myriad-Dreamin/typst.ts/blob/ea3cf3a0de3529fe91cb6b9024ba11593743ac37/packages/compiler/src/lib.rs) implementations.
- Keep `typst-vector` unchanged. Use the first incremental result as `full: true`
  with a fresh render session. For `fullPreview`, reset the incremental server and
  compile again. This matched the ordered page-one pixels on both versions.
  Pass subsequent results intact to `manipulate_data(session, "merge", bytes)`.
  A stale B after A/B/C changed C's pixels. A/C skipped B's new page and glyphs
  and panicked in the renderer. Never drop an emitted merge, even after cancellation.
  If delivery is uncertain, replace the renderer and request a full preview.
- Avoid [`current()`](https://github.com/Myriad-Dreamin/typst.ts/blob/ea3cf3a0de3529fe91cb6b9024ba11593743ac37/crates/conversion/typst2vec/src/incr.rs).
  Its `new,` prefix caused an alignment panic on reset. Removing it led to
  `UnknownItem` during drawing. A panic can leave the draw promise pending.
- Full diagnostics include severity, package, path, message and a range string.
  In `first\né😀 #nosuch`, the name was at `1:4-1:10` on both releases.
  Both axes start at zero. Columns count Unicode scalars (UTF-16 would start at 5, UTF-8 at 8).
  Convert both endpoints against the snapshot to one-based UTF-16 and keep the exclusive end.
  Strip the leading slash from project paths. Preserve package identity separately.
  Group `hint` traces with the preceding diagnostic and retain their locations.
  Some advice is inline in `message`.
- All 11 Typst samples on each version matched success/error and all six successes
  had one page. Ten matched the manifest including primary diagnostics.
  `typst-error-missing-file` reported access denied on main.typ line 2 instead of
  “file not found”, even with MemoryAccessModel. Keep the CLI fixture. Test this
  browser difference explicitly. The imported error also traced the call on main.typ
  line 4. The unknown-font warning appeared on line 1 with the separate diagnostics call.
- Export the last compiled snapshot with `world.get_artifact(1, 3)`.
  `pdftotext` recovered “Selectable” and the value of `sys.version` from each PDF.
  This confirms a text layer. I did not test dragging a selection in a PDF viewer.
- Both engines diagnosed `#while true {}` as “condition is always true” and
  a variable condition as “loop seems to be infinite”. A ten-million-step sum
  was still running at 100 ms. Terminating the worker stopped it. A new worker
  compiled successfully after that and after an injected uncaught JS error.
  The synchronous WASM call cannot process a queued cancel message.
  Run the timer outside. On cancel emit `cancelled`, recreate the worker from
  retained files and start a full stream. On timeout or crash emit `failed` and
  close the session. Preserve the last compiled files for export across updates.
- Leave both jump methods absent. The [renderer declarations](https://unpkg.com/@myriaddreamin/typst.ts@0.8.0-rc4/dist/esm/renderer.d.mts)
  expose `getSourceLoc(elementPath)` on both releases. rc4 adds
  `hitCanvasPageBound` (kind and rectangle). Neither web compiler exposes
  the [Rust span queries](https://github.com/Myriad-Dreamin/typst.ts/blob/ea3cf3a0de3529fe91cb6b9024ba11593743ac37/crates/conversion/typst2vec/src/incr.rs)
  needed for file/offset ↔ page coordinates. No end-to-end jump was demonstrated.
  Split jumps out of C7 until bindings exist. No shared interface edit is needed.

## B4 and offline packages

Both versions use the same [registry source](https://unpkg.com/@myriaddreamin/typst.ts@0.8.0-rc4/dist/esm/fs/package.mjs).
`FetchPackageRegistry` uses synchronous XHR to
`https://packages.typst.org/preview/{name}-{version}.tar.gz`.
It unpacks via `context.untar`, inserts files in the access model and returns a directory.
Use one MemoryAccessModel with `initOptions.withAccessModel` and
`initOptions.withPackageRegistry`. Override `resolvePath` to return a same-origin URL.
Catch network errors and return undefined on misses.

I served real archives through local Playwright routes. On both versions a CeTZ 0.3.4
circle loaded CeTZ (76,903 bytes) and then oxifmt 0.2.1 (11,994 bytes).
After blocking all requests, a direct oxifmt import and the edited circle still built.
Uncached ctheorems 2.0.0 produced a package-not-found diagnostic.
This tested warm memory, not persistence across reload.

For B4 accept only validated preview names and exact versions. Construct the fixed
upstream URL server-side. Cache immutable archives by namespace/name/version and
cap compressed and expanded sizes. Serve gzip bytes without HTTP content decoding.
Preseed archives for disconnected installs. Persist them locally for offline restarts.
A synchronous miss blocks the compile worker. For async storage, record misses,
return undefined, fetch outside the compile, populate memory and retry the frozen
revision until no new dependencies appear. Bound retries and suppress intermediate
miss diagnostics. [resolve](https://unpkg.com/@myriaddreamin/typst.ts@0.8.0-rc4/dist/esm/internal.types.d.mts)
returns a path or undefined. It cannot await fetch or IndexedDB.

## Fonts

Both bare builders returned an empty font list. The JS driver's default `text`
set requests 17 files from `https://cdn.jsdelivr.net/gh/typst/typst-assets@v0.13.1/files/fonts/`.
They are four DejaVu Sans Mono, six Libertinus Serif, four NewCM10 and three
NewCMMath faces. This list comes from the [stable](https://unpkg.com/@myriaddreamin/typst.ts@0.7.0/dist/esm/options.init.mjs)
and [rc4](https://unpkg.com/@myriaddreamin/typst.ts@0.8.0-rc4/dist/esm/options.init.mjs)
sources. Optional CJK and emoji use typst-dev-assets on jsDelivr (v0.13.1
for stable and v0.15.0 for rc4). The CJK set includes Noto Serif CJK SC,
which does not supply the sample's two named Sans families.

- Ship a pinned same-origin text set. Use `loadFonts(bytesArray, { assets: false })`
  or the tested builder's `add_raw_font(Uint8Array)`. Supplying fonts alone
  can still enable CDN defaults. The benchmark's three faces cost 1.82 MB raw,
  1.27 MB gzip. They omit italic, mono and other weights.
- Offer Noto Sans CJK Regular TTC as a separately cached pack (19.48 MB raw,
  15.57 MB gzip). It covers SC and JP in one file. With it the sample
  produced one page without warnings and both paragraphs extracted intact.
  Without the TTC both releases warned about both families and PDF extraction
  lost the first Chinese character. Preload for CJK installations or bundle
  for disconnected use. Add bold for weight fidelity. Subsets save space but risk
  missing the next character typed. I did not measure subsets or inspect glyph shapes.

## Decision limits

[Registry dates](https://registry.npmjs.org/@myriaddreamin%2ftypst.ts) put stable on
1 June 2026 and rc4 on 9 November after three June candidates. Pin all three
packages together. Open reports cover [strict CSP](https://github.com/Myriad-Dreamin/typst.ts/issues/915),
[SVG injection](https://github.com/Myriad-Dreamin/typst.ts/issues/909) and
[hidden-tab drawing](https://github.com/Myriad-Dreamin/typst.ts/issues/889).
These are upstream reports. I did not reproduce them. Use canvas and verify the
production worker policy before shipping. Reassess if rc4 breaks that policy,
leaks over longer sessions or fails real projects that stable handles.
Retest a final 0.8 release before upgrading.

In Architecture, replace the browser Typst decision and open version risk with
the rc4 pin and the remaining CSP, memory and jump checks. In Self-hosting specify
bundled text fonts and an optional mirrored CJK pack. B4 still needs a real proxy.
I did not test Electron, other browsers, real network latency, server persistence,
native crashes, full-document rasterization or CLI layout parity.

## Review notes

Added by the coordinating Opus agent from the published packages and upstream sources. Nothing here was run.

- **The compiler conflicts with the policy in [S1](S1-modern-monaco.md).** `new TypstCompilerBuilder()`
  uses `new Function`, so it fails without `'unsafe-eval'`. [Upstream issue 915](https://github.com/Myriad-Dreamin/typst.ts/issues/915)
  is open and says that rc4 is affected too. The page's policy must stay strict. A worker loaded from a URL gets its policy
  from its own response headers, so C7 should first try allowing `'unsafe-eval'` for the Typst
  worker script only, on the web and through Electron's `app://` handler. The alternative is to
  replace the `new Function` calls when bundling. The renderer runs in the page and contains
  one too, so C7 must check that drawing works under the strict policy.
- **Source jumps can come from L2.** That task already builds Tinymist to WASM ourselves, and
  Tinymist has the jump code (`crates/tinymist-query/src/jump.rs`). L2 should export both
  directions from that build. Until then, browser Typst has no jumps.
