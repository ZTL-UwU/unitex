# Project history

Written 29 December 2026. The design was chosen from three proposals and tried as a prototype. This is how it gets built.

People can see what changed in a project between any two moments, by whom and when, in the source and on the pages. They can put back single passages, files or the whole project. Nobody has to save anything for that. They can give a moment a name, which the app calls a tag.

## What it looks like

The history has a window of its own in place of the editor, opened with the button to the right of Share or with Ctrl+Shift+H. If others changed the project since the last visit, the button has a dot and its label says who ("Ana changed this since Sunday").

- **On the left** the list of times: Since your last visit (only if anything changed since), Tags, and the sittings by day for two weeks and by month before that. A sitting is named after the section where most of it happened. Filters are a person, a file and a day.
- **One bar** says from when to when, has the files with changes, and steps through the changes.
- **The source** is one scroll through all changed files, in the order in which the document includes them. Removed text stands inside the later text. Unchanged lines are folded. The text is read-only, and each file can be opened in the editor.
- **The pages** beside the source are those of the later moment, or of the earlier one with Before, with marks on the words that changed. They scroll together with the source. A phone shows one of the two at a time.
- **A card above each change** says who changed it and when, and has Revert and the history of its passage. Changes of the same half hour with no text between them share one card, and Revert takes back all of them. Nothing can be selected: the arrows go to the next card from wherever the reader is. Only moves, new names and new line breaks have words of their own, because the colours do not show them. Reverting always changes today's text, and nothing else in it.
- **Restore project** lists what happens to each file, lets people leave files out, and warns if a file would then be missing. It keeps the present state with the tag "Before restoring", and it can be undone.

| | Owner, editor | Commenter, viewer |
|---|---|---|
| Times and authors | All | None |
| Filters | Yes | No |
| Tags | See, add, rename, delete | See their names and dates |
| Compare | Any two moments | Tags and now, without who and when |
| Revert, restore | Yes | No |

The server enforces this. It does not send what someone may not see.

## What is kept

A Yjs document drops deleted text, and merging its updates drops who wrote them. The live document stays like that, because it keeps projects small and quick to open. The history is a second record beside it.

- **Every update** is stored with its number, time and author. When the updates of a document are merged, they move into the history in the same transaction, instead of being deleted.
- **Nothing gets into the merged state alone.** Merging on the server can include edits that are not stored yet. They have to be stored in the same transaction, or a crash would leave them out of the history, and all later edits that build on them could not be shown.
- **A part** is what one author did within ten minutes, as one Yjs update. It says by itself who inserted and deleted what. The parts of all authors in the same ten minutes form a window. A moment is the number of the last update before it, and only the ends of windows can be shown. See `packages/project-model/src/history.ts`.
- **A named version** is a name for a moment, and what people see as a tag. Windows end there, so it stays exact.
- **Limits:** 32 MiB for each project and 200 named versions. Beyond that, the oldest half is folded: text that was there at a named version stays, and what came and went in between is dropped, as are authors and times. That happens only if it saves a quarter of what was not folded before. Otherwise the history stays complete, and is tried again once it has grown by a quarter. What grows without end is long passages that come and go, and there folding helps. For ordinary typing it makes about what the live document stores, which has a limit of 20 MiB, so a history of that stays below about 27 MiB. If a project first has much typing and then many such passages, the oldest half is only typing at first, so it can get to about twice the limit before folding helps. Text that is in one named version and not in the next always stays, so a history with many of those can get larger.
- **Projects from before** start with one part that holds their present text, without an author.
- **Binary files** stay as long as the history mentions them.

The author comes from the connection that sent an edit, or from the request that gave a new project its content, and the time is when the server got it. Edits made offline count from when they arrive.

**Computed in the client.** The app loads the parts when someone opens the history, applies them to a document that forgets nothing, and works out everything else there: sittings, comparisons, deleted passages and restoring. The server only stores, checks permissions and folds. For commenters and viewers it folds at each named version and at the present moment, and sets all times to 0. So the parts hold no more than those versions, except the lengths of text and the IDs of files that came and went.

**Restoring is an ordinary edit.** Text that was put back is new to Yjs, so comparisons look at the text too: something removed and inserted again in the same place counts as unchanged.

**On this computer** the same record is kept in IndexedDB and SQLite, without authors. Uploading a project to a server starts a new history there, and the upload dialog says so. Offline copies of server projects record nothing. Their history needs a connection.

## Interfaces

### Storage (`DocumentStore`)

```ts
/** Also notes the time, for the history. */
append(project, update): Promise<void>
/** With `keep`, the removed updates become part of the history. */
compact(project, cursor, state, keep: "history" | "nothing"): Promise<void>

/** Includes the updates that are not compacted yet. */
loadHistory(project, after?: number): Promise<StoredHistory> // { parts, versions, completeSince }
/** Names a moment, the present one if `seq` is null. The answer has the real one. */
nameVersion(project, { id, name, seq }): Promise<NamedVersion>
renameVersion(project, id, name): Promise<void>
deleteVersion(project, id): Promise<void>
```

The merged state is stored apart from the updates that came after it, as on the server, so that it never gets into the history as if someone had written it. Only a project from before the history takes it as its first part. `"nothing"` also deletes a history until then, because later parts could not be shown without it. `completeSince` is the moment from which on nothing is missing: the end of that first part, or of what was folded.

Measured on this computer's storage with a text of 100 KB. Five hours of typing without a break, stored 50,000 times, make a history of 0.23 MB, with the text itself. The updates had 1.45 MB. `packUpdate` joins what was typed in one go. Without it the history had 1.02 MB, and it adds less than 1 ms to a compaction of 2,000 updates. SQLite was on an SSD. The browser's database was in memory, so a disk adds to its times.

| | SQLite | IndexedDB in Chromium |
|---|---|---|
| Storing an edit, median | 1.3 ms | 0.1 ms |
| Compacting 200 updates | 4.5 ms | 13 ms, and 9.5 ms without history |
| Compacting 2,000 updates | 51 ms | 133 ms |

Folding 16 MB in 390 parts took 2 seconds in the browser, and never kept the page busy for more than 25 ms at once. That history was mostly long passages that came and went. Folding ordinary typing makes it larger: those five hours grow from 0.23 to 0.4 MB, because Yjs keeps a piece of its own for each gap that deleted text leaves.

Histories for the limit, simulated without named versions. Someone types 60 characters at a random place and takes back the last ones, again and again. The ratio is the same for documents of 0.5, 1 and 2 MB, so for 20 MiB it is calculated.

| Taken back | History, in sizes of the document | Oldest half, folded |
|---|---|---|
| None | 0.84 | 1.17 times as large, stays |
| 10 of 60 | 0.82 | 1.2 times as large, stays |
| 30 of 60 | 0.97 | The same, stays |
| 45 of 60 | 1.20 | 0.85, stays |
| All 60 | 2.76 | 0.4, is folded |
| Passages of 3,900 characters, pasted and deleted | 22 | 0.06, is folded |

### Routes

| Route | Who | Answer |
|---|---|---|
| `GET /projects/:project/history` | `read` | `{ latest, versions, people: { id, name }[], lastVisit: { seq, at } or null, changedBy, completeSince: { seq, at } or null }` |
| `GET /projects/:project/history/parts/:after` | `read` | `encodeHistoryParts`: the summary as JSON followed by `encodeParts` of what came after this number (0 for all), both from one moment in the database, streamed with gzip when accepted. |
| `PUT /projects/:project/versions/:version` | `edit` | `NamedVersion`, from `{ name, seq }` |
| `PATCH /projects/:project/versions/:version` | `edit` | |
| `DELETE /projects/:project/versions/:version` | `edit` | |

- **After a number:** updates that are not merged yet are gathered from there on. If a merged window contains the number, the whole window comes, and replaces what the client had for it.
- `people` has everyone who wrote in the project or named a version, also those who have left it. It is empty for commenters and viewers, as is `changedBy`, and their versions have no `createdBy`. Their `lastVisit` is null. They always get all parts, whatever `:after` says.
- `changedBy` lists who else changed the project since the last visit. It is enough for the button, so the app doesn't load the history for it.
- **Last visit:** a visit ends when the last connection of an account to the project closes. One that begins within 30 minutes continues the visit before.
- Naming a moment inside a merged window names the end of that window.

### Logic (`@unitex/history`)

`ProjectHistory` in `packages/history/src/types.ts`. Screens get its plain values, and callbacks for everything that changes something.

## Tasks

Each is one pull request at medium effort, by Astra for H5 and Opus for the rest. Neon reviews. The approved prototype is the reference for looks, texts and behaviour. [DESIGN.md](DESIGN.md) wins where they differ.

| Task | Packages | After |
|---|---|---|
| H0. Remove the old saved versions | all | |
| H1. Server: record, routes, visits, folding | `server`, `server-api` | H0 |
| H2. This computer: the same in memory, IndexedDB and SQLite | `project-model`, `workspace` storage, `desktop` | H0 |
| H3. Logic: comparisons, sittings, reverting | `history` | |
| H4. Screens with sample data | `app-ui`, `ui`, highlighting in `editor` | |
| H5. All of it in the apps, with the source only | `workspace`, `web`, `desktop`, `e2e` | H1 to H4 |
| H6. Pages: old builds, marks, scrolling together | `preview`, `workspace`, `app-ui` | H5 |

**H1 is done when** tests on PGlite and Postgres show: authors and times survive merging and a restart; a crash between merging and storing loses no edit from the history; two people who type at once keep their own text; a project from before opens and has its first part; a history over the limit is folded and all named versions still have their exact text; a viewer's parts contain no text that no named version had, and no account IDs; an old picture outlives the clean-up.

**H2 is done when** the shared storage contract covers all of it for each adapter, databases of the last version open with their projects, and a crash loses neither edits nor history.

**H3 is done when** random edits by several authors, including moved, deleted, returned and renamed files, give the right text for every window; comparing, reverting everything and comparing again finds nothing; and a book-sized project with a year of history opens within two seconds and compares within 200 ms, measured and written down here.

Measured on 2026-12-29 with Node, on a book of 1.53 MB in 40 files that three people wrote in a year (13,854 updates in 2,808 parts): opening it with all sittings takes 0.7 to 0.9 s. Comparing the whole year, with its 7,412 changes, takes 160 to 190 ms, half a year 105 ms, the last month 30 ms and two older moments 110 ms. Finding everything that was ever deleted takes 150 ms and a new part 10 ms. To repeat it, run `UNITEX_HISTORY_SPEED=1 bun run test --project @unitex/history speed --silent=false`. `UNITEX_HISTORY_SEEDS=100-200` runs the random edits with other seeds. Some changes can only be taken back together, by restoring the file: two files that swapped their names, two people's changes in one word, and two line breaks for one that was there before. Taking a change back never joins two lines that were not one before, and never brings text into a comment that it was not in.

**H4 is done when** the states of the prototype can be shown from sample data in both themes and at phone width, everything works with the keyboard, and the accessibility checks pass.

**H5 is done when** end-to-end tests with two people cover: the button, comparing, putting a passage back, undoing it, restoring while the other one writes, naming a version, a viewer, and a project on this computer.

In Chromium on the H3 book, opening the model and working out the sittings in batches took 979 ms. The longest measured interval between yields was 83 ms. Comparing all 7,412 changes took 137 ms, the last month 21 ms. These times exclude the network and drawing the screen. Opening in one turn took 652 ms. The apps yield after about 160 parts, always at the end of a window, skip computing sittings for viewers, load `@unitex/history` in parallel with the single history request, and gather live edits for half a second before refreshing. While history is open they also check for names from other windows every ten seconds while the tab is visible, and once when it becomes visible again.

Opening the history against the server (measured on 2026-12-31 with PGlite for query counts, payload bytes, server wall time and client decode/open/compare; time to the first comparison is calculated with 60 ms per database round trip and 30 ms per HTTP request, excluding bandwidth transfer):

| Case | Requests | DB round trips (after session) | Wire bytes (gzip level 4) | First comparison (calculated) |
|---|---|---|---|---|
| Small project (16 KB, 1 part), editor — before | 3 | 38 (32) | 19.4 KB | 2,401 ms |
| Small project, editor — after | 1 | 4 (2) | 1.9 KB | 283 ms |
| Small project, viewer — before / after | 3 → 1 | 26 → 4 (2) | 19.9 KB → 2.8 KB | 279 ms |
| H3 book (1.53 MB, 2,808 parts), editor — before | 3 | 41 (35) | 2.74 MB | 3,637 ms |
| H3 book, editor — after | 1 | 8 (6) | 1.02 MB | 1,676 ms |
| H3 book, viewer — before | 3 | 29 (23) | 2.16 MB | 3,723 ms |
| H3 book, viewer — after (cold / warm cache) | 1 | 8 / 4 (6 / 2) | 0.91 MB | 1,319 ms / 473 ms |

**H6 is done when** both states of the sample paper show their pages with marks in the browser and with a compiler of the computer, a time that does not build says so and shows the nearest one that does, and only one older state is built at a time.

[ARCHITECTURE.md](ARCHITECTURE.md#pages-of-older-states) says how it works. Where it differs from what was planned, or was open:

- **The live preview pauses** when the first older state has to be built, not when the history opens. Two engines are never in memory. The present state uses the live preview's own pages if they are up to date and without errors.
- **Typst has no source locations,** neither in typst.ts nor in its own program. Its changes are found by their words, so a change of only a formula, a picture or a repeated short word can lack a mark.
- **A state with errors that still has pages,** as is usual in LaTeX, shows them and says so. Only one without pages is replaced by the nearest that builds, out of at most five.
- **LuaLaTeX of the computer** makes an index of fonts if the person has none. An older state gets a copy of the one that the live build made, or it would make its own each time that the history opens. Measured with an empty `TEXMFVAR` and a font from `fontspec`: its first build takes 1.4 s, and 17.4 s without the copy. If the live build has not made one yet, the older state still has to.
- **A text that went** has its mark on the earlier pages only. The prototype also had a small sign at the gap on the later ones.

Measured on 2026-12-30 on Linux, from choosing a version to its marks on the pages. The paper has 3 pages, and the long one 57 to 66. "Second" is another version after the first, and "back" is one that was there before. Memory is that of the page with its engine (the sum of `Pss` of all renderers), and on the desktop that of the whole app with its compilers, every 60 to 80 ms.

| | First | Second | Back | Peak while editing | Peak in the history | After it |
|---|---|---|---|---|---|---|
| LaTeX in Chromium, realtime-tex | 2.4 s | 0.9 s | 0.15 s | 947 MB | 963 MB | 758 MB |
| The same, 66 pages | 4.1 s | 0.9 s | 0.13 s | 871 MB | 1,040 MB | 753 MB |
| Typst in Chromium | 0.2 s | 0.1 s | 0.1 s | 579 MB | 642 MB | 447 MB |
| The same, 57 pages | 0.9 s | 0.4 s | 0.1 s | 635 MB | 851 MB | 500 MB |
| Desktop, latexmk with LuaLaTeX | 1.4 s | 0.9 s | 0.03 s | 914 MB | 977 MB | 819 MB |
| Desktop, Typst's own program | 0.9 s | 0.9 s | 0.2 s | 961 MB | 1,036 MB | 997 MB |

Each number is from one run, with the engine's files already on the computer.
