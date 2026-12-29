# N2. Checkpoint storage in a worker

**All 180 book chains, 15 R11 samples, 12 cross-browser chains and
13,510 small-document edits matched clean runs.** The two Chromium
memory trials stayed below 1,621 MiB. All three books met both cursor
targets. Page saves and nearby restores missed their separate p95
targets. The trials cover the worker without the editor and viewer.
They do not establish the memory cost of the full app.

## A. Checkpoints kept across early stops

The seed 20261228 chose one prose change in each of three separated
parts of the book. Changes accumulated through 40 chains per book. A
restart counted only if its checkpoint ID belonged to the preceding
kept suffix and was at least five pages beyond the stop. The Node
harness used one checkpoint per page with a 3,000 MiB history budget.

| Book | Pages | Chains | Early stops / edits | Kept restarts | Final history, MiB | Reclaimed, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 263 | 40 | 120 / 120 | 80 | 2,006.8 | 1,116.4 |
| Thesis | 177 | 40 | 120 / 120 | 80 | 1,774.4 | 1,446.6 |
| HoTT | 462 | 40 | 120 / 120 | 80 | 2,964.0 | 1,524.5 |

The second set used the same seed and 20 chains per book, four per
pattern. The patterns inserted and removed a comment line around
another edit, edited a later file then an earlier one, changed two files
together, changed a global definition from A to B to A before using it,
and split a paragraph with `\par`. Each chain ended with a clean
comparison, including chains that required a full replay.

| Book | Chains | Early stops / edits | Kept restarts | Replays to exit |
| --- | ---: | ---: | ---: | ---: |
| FPGA | 20 | 51 / 52 | 11 | 1 |
| Thesis | 20 | 50 / 52 | 7 | 2 |
| HoTT | 20 | 43 / 52 | 8 | 9 |

The clean oracle starts a separate engine without recording. It requires
at least one page, consecutive numbers from one, a nonempty binary
list for every page, and identical hashes for lists, links and destinations.
It checks the auxiliary file set and all bytes including closing writes,
and validates append offsets and file contents against the clean MEMFS.
The FPGA dormant macro and failed lookup cases both triggered a stale
read and matched the clean result after replay from the safe checkpoint.

### Small documents

Two regression seeds failed with the earlier store at `3712eaa`.
Seed 0 changed a definition twice to the same new value, then read
it from a retained heap. Page 6 differed from a fresh run. Seed 1
shortened an unread tail after `\endinput`, then changed the first line
of the closed input. Page 1 differed. The same two seeds passed with
the revised store.

For seeds 0–2,999 the generator made 3,000 five- to eight-page
documents with one to three input files and three to six successive
edits per document. It checked a fresh run after every edit. All 13,510
comparisons passed, with 10,510 early stops and 2,320 restarts from the
preceding retained suffix. The inputs include counters, macros, boxes,
links, destinations, repeated inclusion, missing and newly created files,
Lua byte reads and files written and read back. On failure the script
reports the seed and retries shorter page counts down to five.

### Long edit sequences

Each R11 sequence runs all 555 entries in one Node worker with a
4,000 MiB store, restoring for every edit. A newer keystroke can cancel
a speculative replay after four pages. The next edit includes all
unsettled changes. The test runs through a stop or exit before switching
files and at edits 61, 185, 309, 433 and 555. HoTT edit 185 contains
the unfinished command `\betaf`. Its oracle accepts only that known
nonstop-mode error and still compares every page and file.

| Book | Edits | Early stops | Completed at exit | Cancelled | Clean samples |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 555 | 412 | 1 | 142 | 5 |
| Thesis | 555 | 394 | 0 | 161 | 5 |
| HoTT | 555 | 449 | 0 | 106 | 5 |

Replaying the preamble initially exposed corruption of preloaded
auxiliary files. The store had treated every versioned input as read-only.
The revised store tracks mutations to byte inputs as well as new outputs.
All three workers then completed, and repeating with the additional
guards for prefix probes and stale output reads produced identical
sample manifests.

### Firefox and WebKit

Two three-edit chains ran per book in Firefox 162.0.1 and WebKit 27.2.
Firefox took a checkpoint every fourth page. The WebKit profile used
an 840 MiB file cap
and a checkpoint every 48 pages, choosing prose near each saved page.
These runs exercised correctness with sparse histories. They used a
512 MiB RAM budget. Each cell gives early stops / kept restarts / peak MiB.

| Book | Firefox | WebKit |
| --- | ---: | ---: |
| FPGA | 6 / 4 / 1325.2 | 6 / 4 / 1451.2 |
| Thesis | 6 / 4 / 1305.9 | 6 / 4 / 1427.4 |
| HoTT | 6 / 4 / 1345 | 6 / 4 / 1471.6 |

## B. Cursor readiness in Chromium

The worker saved the first page, then every second page on FPGA and
the thesis and every third page on HoTT. It also saved
intermediate waits on slow pages. Away from the cursor the first timed
wait starts after 300 ms of work on a page. Near it and after the first
wait the interval is 25 ms, subject to TeX reaching a command boundary.
The cursor pins a checkpoint before the requested line, retaining a
paragraph fallback during replay so an overshoot need not replay twice.

The 60 jumps per book alternated far (at least 20 pages) and near (one
to five pages), 40 before and 20 after five edits. Candidate locations
include pages without surviving checkpoints. The measurement includes
search, restore, replay and saving. Pairs give median / p95 in milliseconds
by nearest rank. The marks are under 100 ms and 300 ms respectively.

| Book | Ready / jumps | All | Near | Far | Maximum |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 60 / 60 | 68.96 / 166.1 | 58.48 / 183.11 | 71.75 / 164.67 | 221.13 |
| Thesis | 60 / 60 | 67.21 / 173.48 | 53.47 / 173.48 | 83.86 / 215.57 | 1668.22 |
| HoTT | 60 / 60 | 83.15 / 218.73 | 61.7 / 122.94 | 133.97 / 238.16 | 246.21 |

Opening runs from the first worker step through exit. It excludes engine
setup and construction of the comparison index after exit. The opening
cost per page divides time spent in all saves in that interval by all pages.
The save distribution counts actual page saves. Each restore distribution
uses 40 jumps measured separately from cursor preparation. The individual
p95 aims were below 3 ms to save and below 10 ms to restore nearby.

| Book | Opening, ms | Save cost / page, ms | Page save | Nearby restore | Far restore |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 13868.7 | 4.38 | 5.37 / 17.75 | 13.63 / 29.42 | 47.95 / 82.86 |
| Thesis | 26445.5 | 17.12 | 5.72 / 24.89 | 9.7 / 38.05 | 60.89 / 101.63 |
| HoTT | 18265.6 | 3.72 | 7.66 / 29.86 | 7.67 / 14.33 | 79.94 / 138.45 |

## C. Browser memory

On Linux a fresh Chromium 161.0.8219.4 profile opened the book, edited
100 distinct locations and jumped 50 times, once after each pair of
edits. Every 400 ms the harness enumerated all descendants of Node and
summed Pss plus SwapPss from [smaps_rollup](https://docs.kernel.org/filesystems/proc.html)
for the browser, renderer and helpers. This excludes the Node harness,
editor and viewer. Sampling can miss brief peaks. The test aborts at
1,621 MiB. A MiB is 1,048,576 bytes.

| Book | Peak, MiB | Samples | Final RAM charged, MiB | Final disk, MiB | Checkpoints left | Thinned |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FPGA | 1417.7 | 148 | 195 | 1703.8 | 245 | 80 |
| HoTT | 1339 | 160 | 140.8 | 2304 | 118 | 581 |

These timings cover the longer memory run. Edit time starts after changing
the source text and includes choosing a restart, restoring, running and
joining. Jump distances in this run are unconstrained.

| Book | Early stops / edits | Ready / jumps | Edit, ms | Jump, ms |
| --- | ---: | ---: | ---: | ---: |
| FPGA | 99 / 100 | 50 / 50 | 188.95 / 934.63 | 69.81 / 152.15 |
| HoTT | 100 / 100 | 50 / 50 | 223.06 / 1577.95 | 123.54 / 282.83 |

In this longer run the HoTT median exceeded the 100 ms target used for
B. The history filled its disk allowance and ended with 118 checkpoints
for 462 pages.

## What is stored

The first store merged raw deltas under memory pressure. It exceeded
the browser limit while opening FPGA. Thinning also dropped the record
of a closed source, so an edit on page 54 restarted on page 60. The
current store shares an address map and keeps input dependencies with
each checkpoint, independently of which earlier pages survive.

The worker owns one engine and one history. Supply the compiled module,
glue, matching format, Lua files, adapters and immutable input versions.
The map includes every project file. A missing entry means the file does
not exist. Registered line streams use the engine's source adapter. Mark
other inputs with `byteInput` and provide their bytes and an empty line
index. The runner installs these in MEMFS without registering them as TeX
line streams. A preloaded auxiliary file can itself be overwritten, so its
writes also belong to the file history.

A saved memory image is an address map. Each 256 KiB region shares its
index with the parent until a marked block changes. A run in the index
points straight to a packet of at most 256 blocks of 256 bytes. Restoring
reads each needed packet once, in either direction, even across branches.
A far restore never walks a chain of deltas. Restore also clears memory
above a shorter image, restores original stream and filesystem node
identities, stack pointer, generation counters, pending file events, page
and paragraph state, and moves suspended source streams to their logical
line numbers. Only complete saves become selectable. A failed restore
blocks stepping and saving until a full restore succeeds.

The packet format stores an eight-bit mask for each group of eight bytes,
then the nonzero bytes. Incompressible packets stay raw. The worker uses
a small SIMD WebAssembly module built from this package's own C source.
Regenerate it from `packages/compiler-tex` with `sh codec/build.sh` using
Clang 23 and wasm-ld. The build embeds it in TypeScript. Neither the unit
tests nor the package build needs the TeX engine or a C compiler.

The store charges RAM for packets, region indexes, source versions, stream
and file snapshots, stale entries and reusable buffers. It counts shared
data by reference and estimates JavaScript object overhead. The browser
measurements cover costs outside that estimate, including the VM, adapter,
fonts, page lists and comparison index. Allocation failure in the browser
itself cannot be caught reliably.
The store thins distant, cheap checkpoints first, protecting the base, live
state, focus and pins. A save that still cannot fit returns a refusal.
The caller can keep running without that checkpoint or reopen the job.

The default RAM ceiling is 144 MiB. Disk has a separate cap of 2,304 MiB.
The worker reuses freed extents in 1 KiB size
classes and splits larger holes when the file is full. The first short
write or storage failure disables new spills. Reads must still succeed
in full. A failed disk restore requires a good image or a fresh job.
The engine-free `/storage` export gives each worker a scratch file with
a unique name and holds a Web Lock for its lifetime. A later sweep removes
abandoned files only when it can take their locks. Missing storage or lock
support selects RAM alone. This is scratch space, with no persistence
guarantee between sessions.

## Restart and stopping rules

The runner tests every consumed input against the proposed project.
Only suspended source streams can reuse a prefix. Closed files, byte
reads, failed lookups and metadata probes after delivery require equality
of the whole logical version, even when TeX stopped at `\endinput`.
A join updates the logical versions of kept checkpoints and adds any
dependencies introduced in the new prefix. An open file must still have
a valid buffered line. The engine probes metadata before opening a file.
The adapter cannot reliably distinguish those probes from Lua asking for
metadata before the first line. The caller must exclude unaudited probes
and aliases from the reuse policy.

The package compares complete recorded runs, starting with the union of
installed keys. Absence differs from a zero digest. It checks both input
stacks including unread bytes, boundary, streams, closing reads, failed
lookups, line dependencies, future reads and changed writes. Unknown risk
bits, missing records or closing evidence, errors and unsupported events
block reuse. The caller must establish that the edit has been consumed,
pin the environment and audit Lua and callbacks. The book trials accept
risk bits 1 and 2 only for these fixtures. They provide no such evidence
for arbitrary documents. Lua that can call `pdf.includeimage` or
`pdf.includefont` is excluded. Closing and line-dependent writes must
agree for file reuse. Do not reuse a provisional log or PDF, feed spliced
files back into TeX or skip a clean export.

A stale entry stores the digest actually held by a saved heap. Repeated
joins compare that digest with the new logical value up to the next
assignment in the kept suffix. An assignment to the same logical value
does not repair an old heap. A new branch inherits only unassigned stale
names. The runner checks incoming reads, failed lookups, always-compared
slots, changed output readback and the closing phase before publishing
pages. It suppresses suspect results and requires a restart. The runner
no longer inserts macro definitions. The package exports the runner and
the online comparison. The driver, worker messaging and document session
remain for N3.

## Performance experiments

On the first 100 FPGA pages, delaying the first intermediate wait from
25 to 300 ms away from the cursor reduced saving from 38.86 to 30.77 ms
per page with the earlier compressor. A 64 MiB recent packet cache
raised that to 34.29 ms. Periodic manual Lua collection took 32.63 ms
versus 32.09 ms with automatic collection in the scan experiment.
The final runs keep automatic collection. Neither the cache nor manual
collection was retained. Recording still decodes borrowed rows when
the engine emits them. The merged adapter owns that decoding and the
comparison needs the rows to index suffix assignments and reads.

With the earlier compressor and all waits the FPGA cursor p95 was
748.8 ms. On HoTT, raw packets saved every third page gave 604.14 ms.
Interleaving masks with nonzero bytes gave 271.76 ms. Separating the
masks and vectorizing the gather and scatter gave 158.47 ms in a pilot
with a checkpoint every second page. These are exploratory runs on the
merged engine. The final measurements use the page distances and trials
specified above.

On the thesis, raising the RAM budget from 224 to 384 MiB hit the
browser cutoff at 1,623 MiB. Some slow pages held many consecutive
timed waits. Weighting eviction by the square of the number of waits on
a page reduced the jump p95 from 1,172.8 to 173.48 ms at 224 MiB.
One measured jump still took 1,668.22 ms. The p95 is not a bound.

With a 1,400 MiB file cap and a 160 MiB memory budget, an exploratory
HoTT run ended with ten checkpoints and a 2,271.74 ms jump p95 across
the stress run. Raising the disk cap left room for more distant pages.
With 224 MiB of history and a checkpoint every second page, HoTT hit
1,624 MiB near the end of the stress run. The final settings use
144 MiB and a checkpoint every third page for HoTT, 224 MiB and every
second page for FPGA and the thesis. The benchmark selects the interval
from the RAM budget. The runner itself can save every page.

## Integration

The package is MIT and contains no engine distribution. The boundaries
and licence checks reserve the future GPL package `@unitex/tex-engine`
for `@unitex/compiler-tex`, exclude it from startup code and prohibit
imports between the two LuaTeX drivers. The existing engine and its
`UNITEX_RTEX` switch remain separate. No engine pin changed. After
release, N3 needs the versioned assets and notices, source offer, its own
switch and a dynamic import from the dedicated web loader. It must supply
the audited policy, handle refused checkpoints and invalidated runs, and
measure the full browser again with the editor and viewer present.

## How to repeat

Use Linux, Node 26.15.1, Playwright 1.66.1 and the unchanged offline
[book fixtures and edit sequences](N1-engine-build.md). Use the merged
[engine and format](../../tooling/tex-engine/README.md) with Wasm and
format SHA-256 prefixes `b464069e` and `27c57976`. Run from the repository
root. Set `OUT` to the absolute directory containing `luatex.mjs`,
`luatex.wasm` and `lualatex.fmt`. Set `FIXTURES` to the absolute directory
with the three pairs of JSON manifests and binary captures and the three
edit lists. The WebKit runs used a launcher that supplies the
libraries WebKit needs on this system. The [layout](../../packages/compiler-tex/test/engine-layout.ts)
accepts `UNITEX_TEX_ADAPTER_DIR` for another build of the matching adapters.
The manual scripts print a skip when their required inputs are missing.

```sh
bun run test --project @unitex/compiler-tex
T=packages/compiler-tex/test
LUA="$PWD/tooling/tex-engine/tex"
node "$T/prove-small.ts" "$OUT" "$LUA" "$FIXTURES" 3000 0
for book in fpga howell hott; do
  node "$T/prove-a.ts" "$OUT" "$LUA" "$FIXTURES" "$book" 40 20261228
  UNITEX_VARIANTS=1 node "$T/prove-a.ts" "$OUT" "$LUA" "$FIXTURES" "$book" 20 20261228
  node "$T/prove-r11.ts" "$OUT" "$LUA" "$FIXTURES" "$book"
  budget=224
  if [ "$book" = hott ]; then budget=144; fi
  node "$T/prove-browser.ts" "$OUT" "$LUA" "$FIXTURES" chromium "$book" timing-and-b "$budget"
  for browser in firefox webkit; do
    node "$T/prove-browser.ts" "$OUT" "$LUA" "$FIXTURES" "$browser" "$book" prove-a-browser 512 2
  done
done
for book in fpga hott; do
  budget=224
  if [ "$book" = hott ]; then budget=144; fi
  node "$T/prove-browser.ts" "$OUT" "$LUA" "$FIXTURES" chromium "$book" memory-c "$budget"
done
```

The small tests can be split by the last two arguments, count and first
seed. Set `UNITEX_ORACLE_DIR` to an empty absolute scratch directory to
separate producing book samples from verifying them. A deferred sample
does not count until its comparison succeeds. With this option also run
the FPGA stale-name test explicitly.

```sh
for job in "$UNITEX_ORACLE_DIR"/*.json; do
  node "$T/clean-oracle-worker.ts" "$job" || exit 1
done
UNITEX_STALE_ONLY=1 node "$T/prove-a.ts" "$OUT" "$LUA" "$FIXTURES" fpga 40 20261228
```
