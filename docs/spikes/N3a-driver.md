# N3a. A driver for our own TeX engine

**`packages/compiler-tex` opens, typesets and exports LaTeX projects with
`@unitex/tex-engine` 0.1.0.** Three books and 13 small documents give the
same pages, links, destinations and PDF as clean runs of the engine, and so
do the books after 100 updates each. The app does not use the driver yet.
An edit typesets everything after it again. Making that live is N3b.

| Document | First page, s | rtex | Settled, s | rtex | Peak, MiB | rtex |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| One line | 1.1 / 1.0 | 1.1 / 1.1 | 1.2 / 1.1 | 1.3 / 1.3 | 469 | 674 |
| Article, 10 pages | 1.7 / 1.7 | 1.9 / 1.8 | 4.4 / 4.3 | 3.0 / 3.0 | 584 | 740 |
| FPGA book | 2.1 / 2.1 | 2.6 / 2.4 | 44.7 / 45.1 | 43.3 / 42.1 | 1,096 | 1,174 |
| Thesis | 2.4 / 2.2 | 2.5 / 2.4 | 118.0 / 117.5 | 75.9 / 77.6 | 1,159 | 1,171 |
| HoTT book | 2.6 / 2.4 | 3.7 / 3.3 | 110.9 / 112.0 | 104.0 / 99.4 | 1,057 | 1,111 |

First / second visit in Chromium, side by side with compiler-rtex, without
the editor and the viewer. Medians of three for the first two documents, and
one measurement for each book. The first page of every document comes no later
than with compiler-rtex, and memory stays below the limit of 1,621 MiB.
The first page comes alone here, while compiler-rtex sends the first three
together. Three pages take as long in the FPGA book (2.6 s) and 0.1 s longer in
HoTT.

**The thesis takes 1.5 times as long to settle.** It needs four full runs
of about 30 s each. Three of them make the PDF, because 43 pages have images.
The article takes 4.4 s instead of 3.0 s, also in several full runs. Both are
work for N3b and N5: stop a run where nothing differs any more, and draw
images without the PDF.

## Design

One worker has the only engine, with one memory. The page has a small proxy
that ends the worker if it hangs, and starts short-lived workers for BibTeX,
MakeIndex and files loaded ahead of time.

| File in `src` | Does |
| --- | --- |
| `driver.ts` | `createTexDriver`, and the proxy with its time limits |
| `tex-worker.ts` | Loads the engine, the format and TeX Live, answers the proxy |
| `session.ts` | One project: builds until settled, exports, sends pages |
| `build.ts` | What a run leaves for the next one |
| `project-files.ts` | The user's files as the engine takes them |
| `plan.ts` | Where a run starts, what it saves, when it stops. **N3b replaces it.** |
| `engine.ts` | One LuaTeX with its files, limits and checkpoints |
| `runner.ts`, `store.ts`, `fs-tracker.ts` | [N2's checkpoints](N2-checkpoint-store.md) |
| `pages.ts`, `jumps.ts` | What the viewer gets, and jumps to and from the source |
| `references.ts`, `program.ts`, `makeindex.ts` | BibTeX and MakeIndex |
| `texlive.ts`, `texlive-fs.ts`, `ahead*.ts` | TeX Live from our server, as files of Emscripten |

- **Options.** `texliveUrl` is the folder with the TeX Live files, and
  `formatUrl` the format of LuaLaTeX. Both have to be on the page's origin.
- **It provides** LuaLaTeX of TeX Live 2026, like compiler-rtex, and also has
  `sourceToPage`, `pageToSource` and `commands`.
- **A build** runs the document, then BibTeX and MakeIndex, and again until no
  file changes that a run has read before writing it. Failed lookups count as
  reads. After six runs it gives a warning instead.
- **Old auxiliary files.** Those from before a change stay for the first run after
  it. What neither that run nor BibTeX or MakeIndex writes again is then removed,
  and another run follows if TeX has read it or looked for it. A run that was
  cancelled or stopped removes nothing. So after `\includeonly`, references
  to chapters that are left out show `??`, the contents lack them, and the numbers
  of the others change, as in a clean run. An ordinary
  LaTeX folder would keep them. `filecontents` without `overwrite` writes only a
  missing file, so each change of such a document takes two more runs.
  What a run wrote only because of such a file goes away in the same way with
  the next run. Nothing is removed twice, so this ends.
- **After a fatal error,** a change in a file that TeX has not read, such as a
  database, starts without auxiliary files, because one of them may be the cause.
- **No PDF until one is needed.** The viewer draws from page lists. A list has
  neither images nor TikZ's own PDF code, so pages with those come from the
  PDF. The first run never makes a PDF, and later runs only if such a page
  exists. This saves about a quarter of a run in a thesis with large images,
  and nothing in the other two books. The pages from the PDF appear at the end.
- **An edit** goes back to the last checkpoint that has read nothing that is
  different now, and runs from there to the end. If the preamble or the
  document class changed, that is the start.
- **Sending pages.** Pages are sent as they finish, and those in view first.
  After an edit the first preview waits until the pages in view are done,
  because the scheduler stops a compile for newer text once it has a preview.
- **The surroundings are fixed.** Clock, time zone, random seed and environment
  are the same in all runs of a session. The time is that of opening it. When
  the date changes, the next compile takes a new one and starts afresh.
- **An export** is a clean run with a PDF and without checkpoints or reuse. It
  starts with the auxiliary files of the build if that has settled, and runs
  again only if they change. Its PDF is apart from that of the checkpoints, which
  stay for the next edit.
- **Reading by lines.** A `.tex` file is given to TeX line by line, so an edit
  keeps the checkpoints before it. If the document opens such a file in another
  way, for example in Lua or for writing, it counts as a whole from then on.

## Limits

| Limit | Value |
| --- | ---: |
| Memory of the engine | 1,024 MiB |
| What a run writes | 384 MiB in 50,000 files |
| What it prints | 4 MiB |
| Checkpoints in memory / in the browser's files | 224 / 2,304 MiB |
| Runs until settled | 6 |
| Time for the runs | 90 % of the session's limit |
| BibTeX or MakeIndex | 5 s, 4 MiB |

After a limit the document gets an error and the session goes on. If the worker
crashes, or is silent for too long, the compile ends with `failed` and only
`close` works. There is only one worker, so **a single command that nobody can
interrupt** (a pattern of LPeg, for example) ends the session. With
compiler-rtex it sometimes survives in the second worker.

`\write18`, `os.execute`, `io.popen` and sockets do not exist. The worker's
script has a policy of its own, in `policy.ts`.

**In a private window, Chromium keeps the file for checkpoints in memory.** It
does not say so, and reports the same quota. Before we noticed, HoTT took
3,200 MiB there after three edits. The driver now times a few small reads: 100
of them take 7 ms there, 0.1 ms in a normal window, and 1 ms in Firefox. A slow
file gets at most 256 MiB. This is a guess, and a wrong one only costs time or
memory.

Where a browser gives no file, or it cannot be written, only memory is left. A
save that finds no room is tried again after 20 times as long as it took. Before
that rule the thesis did not get past page 40 without a file. Now it takes as
long as with one.

## What was taken over

From compiler-rtex, copied and simplified because that package will go: the
reader of TeX Live, SHA-256, loading ahead, the event queue, watching the
worker, stopping it, BibTeX and MakeIndex passes, messages from the log, the
commands of packages, jumps, and pages from display lists. All of this is our
own MIT code. Left out: the second engine, the Rust core, WASI, snapshots of
the preamble, and edited references.

Nothing was copied from the engine. It stays a dependency, and the worker loads
its scripts and Wasm. `licences.ts`, the boundary rules and
`THIRD_PARTY_NOTICES.txt` cover it.

N2's runner and store changed where a real session needed it:

- The checkpoint after the preamble counts for all the time the preamble took.
  Before that it was dropped among many cheap ones.
- Going back to an older checkpoint brings back files that were installed or
  overwritten after it.
- Files that were deleted since an older checkpoint stay deleted after going back
  to it, not only the first time.
- Failed lookups are reported to the runner, so that a new file counts as a
  change.

## Is it right?

[prove-driver.ts](../../packages/compiler-tex/test/prove-driver.ts) compares a
session with runs of the engine from the first line, without checkpoints, reuse
or draft mode, repeated until settled. It compares the page lists, links and
destinations byte by byte, and the exported PDF with that of the clean run.
It fails if the clean
run has no pages or the session reports errors, except in documents that are
meant to. There were no differences.

| Document | Pages | Clean runs | Shown from the PDF |
| --- | ---: | ---: | ---: |
| FPGA book | 263 | 3 | 69 |
| Thesis | 177 | 3 | 43 |
| HoTT book | 490 | 4 | 51 |

The 13 small documents are one line, an article of 10 pages, beamer, TikZ,
BibTeX, a Biber `.bbl`, an index, `\include`, CJK, maths with OpenType fonts,
floats, errors in the text, and a missing package, which gives no PDF.

**Text.** `pdftotext` finds every letter and digit of the lists' OpenType fonts
on the same page of the exported PDF, in all three books. What else it finds is
no more than what older fonts draw, whose glyph names do not always say the
letter, or is on a page with a figure. Two small documents have an exception.
Beamer covers the text of later steps, which the PDF marks as invisible, and in
the CJK document the font lacks one character.

**Edits.** The 555 recorded edits of each book were divided among 100 updates.
Each compile was stopped after 50 to 4,050 ms by the next update, or ran to its
end. Halfway and after the last update, the pages were compared with a clean run:
no differences in any book. Of the 300 compiles 270 were stopped.

**Browsers.** The 15 contract tests pass in Chromium, Firefox and WebKit. The
last two ran once by hand, before the check for private windows was added. CI
runs 132 tests of the driver in Chromium on 102 TeX Live objects
and the format in the repository.

## What the checkpoints cost

Time spent in saving them, in Node with a file on disk. The runs after the
first save more pages, up to every one of the first 24 and every second after.

| Document | Runs, s | Saving, s | Share |
| --- | --- | --- | ---: |
| One line | 0.73, 0.09 | 0.07, 0.01 | 10 % |
| Article | 1.82, 0.88, 0.86 | 0.14, 0.07, 0.07 | 8 % |
| Thesis | 30.8, 30.3, 29.9, 36.8 | 2.3, 2.9, 2.9, 3.9 | 9 % |

## Memory across edits

Opening a book and then three updates of 20 edits each, all to the end, in
Chromium. Peaks in MiB of all its processes, against a limit of 1,621. One run
each, with other work on the computer, so the times are rough.

| Document | Window | Peak, MiB | First page after an update, s | Settled, s |
| --- | --- | ---: | ---: | ---: |
| HoTT book | normal | 1,108 | 0.6 to 0.7 | 15 to 19 |
| HoTT book | private | 1,470 | 9.6 to 9.7 | 21 to 22 |
| Thesis | normal | 1,199 | 19 | 19 |
| Thesis | private | 1,462 | 30 | 30 |

Private windows keep fewer checkpoints, so a run starts further back.

**Why the thesis shows nothing for 19 s.** The updates change page 76. In
Node its new list was ready after 0.46 s, and the preview with it came after
17 s. The page has an image. A list says that there is one, but not which, so
the page has to come from the PDF, and LuaTeX completes that only at the end
of the run. The other 134 pages of the thesis do not wait. The same holds
for the 69 and 51 such pages of the other books.

## What is missing

- **Live edits.** Every edit runs to the end of the document.
- **Images and TikZ** appear only when the document is settled, because page
  lists do not have them.
- **Selecting text by lines.** The lists have no lines, so everything is in
  `other`. Jumps use the text of the page instead of exact positions.
- **Biber, glossaries and nomenclatures** cannot run. The user is told so.
- **Folder names** with `:`, `$`, `~` or `{` have a meaning in TeX's search
  paths. A main file in such a folder does not find its neighbours.

## What comes next

**N3b, live edits.** `plan.ts` has the three choices to replace: `startOf`,
`savesPage` and `isOver`. `Engine` runs without a record so far. For
`OnlineStopIndex` it needs `recording: true`, the policy for unaudited Lua from
N2, and a way to put a kept suffix behind new pages in `pages.ts`. The first run
of a build saves every eighth page only, because its checkpoints serve just the
edits made meanwhile. `prove-driver.ts` is the check to keep passing.

N3b also has to deal with the pages from the PDF. A run that stops early leaves
no complete PDF at all, so an edit on such a page would never show. Until lists
have images (N5), it can keep the page of the last PDF and draw the new text
over it. `drawn-pages` has `covered`, `hidden` and `parts` for that.
compiler-rtex does it line by line, and our lists have no lines yet. It then needs a full run with a PDF when nobody types.

**N5, page lists.** Lines, and what images and TikZ draw, are what the viewer
still needs of the engine. Then no page has to wait for the PDF.

**N6, the app.** It needs:

- The format on our server. It is not in the engine's package. Its name is its
  SHA-256, `27c57976…`, and it only fits `luatex.wasm` with `b464069e…`. Both
  are in `pinned.ts`. Give it to `formatUrl` on the app's origin, with a name
  that never changes its meaning, and cache it for good. It has 5.6 MB.
- `apps/web/src/load-tex.ts`, a switch for the build, and the engine's source
  offer in the notices, as for `@unitex/rtex-engine`.
- The worker's script sent with `texWorkerPolicy`. The readable addresses are
  the app's assets, the TeX Live files and the format. `blob:` is how the page
  stops a busy worker.
- Perhaps `cleanCheckpointFiles` from `/storage` when the app starts. The driver
  already calls it with every session.
- Memory measured again with the editor and the viewer.

## How to repeat it

29 December 2026. Linux, Ryzen 9 8945HS, 16 threads, 30 GB, Node 26.15.1,
headless Chromium 161. The books are those of [N2](N2-checkpoint-store.md).
`ENGINE` has the format, `TEXLIVE` the bundle of
[R5](R5-texlive.md), and `FIXTURES` the books and their edits.

```sh
T=packages/compiler-tex/test/prove-driver.ts
node "$T" "$ENGINE" "$TEXLIVE" documents
for book in fpga howell hott; do
  node "$T" "$ENGINE" "$TEXLIVE" open "$FIXTURES" "$book"
  node "$T" "$ENGINE" "$TEXLIVE" edit "$FIXTURES" "$book"
done
```

For the times, build a page with Vite that loads both drivers, serve it with the
TeX Live files marked as immutable, and open a persistent profile twice. Time
from before `open` to the first preview with a page, and to `done`. Every
250 ms add up `Pss` in `smaps_rollup` for all processes below Node.
