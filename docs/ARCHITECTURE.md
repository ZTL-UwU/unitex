# Architecture

A realtime collaborative editor for LaTeX and Typst, with a web app and a desktop app that share one codebase.

Status: the web app edits, previews and exports projects that are stored in the browser. The server has accounts, projects, roles and files, and lets people edit a project together. The desktop app edits, previews and stores projects on this computer, with the compilers it finds there, and on any number of servers. It has no installer yet. Package versions and licences were checked on 23 December 2026.

## Goals

- Several people edit one project at the same time, with a live preview.
- LaTeX and Typst are both first-class.
- Any TeX or Typst compiler can be plugged in: in the browser, on a server, or installed on your computer.
- The desktop app works without an account, on projects stored only on your computer.
- Anyone can self-host the server.
- Our code is MIT licensed.

Not in the first version: two-way sync with a project folder, Git integration, and source editing on phones. Phones get preview, and comments once those exist.

## Decisions

| Area | Choice | Reason |
|---|---|---|
| Language | TypeScript throughout | The client, server and compiler runner share types and code. |
| UI | React, Vite, TanStack Router | A plain single-page app that both shells can load. |
| Components | shadcn/ui, preset `b27GcrRo` | Component source lives in our repo, so we can change it. See Interface. |
| Desktop | Electron | The code that launches compilers is shared with the server, and there is one browser engine to test. Tauri 2 uses WebKitGTK on Linux, and Tauri 3's Chromium runtime is still in alpha. The cost is a larger install. |
| Editor | `monaco-editor` 0.58.0 with Shiki 4, exact versions pinned | Works in Vite without workarounds and never loads from a CDN. Chosen over `modern-monaco` and CodeMirror 6. |
| Collaboration | Yjs 13, the client of Hocuspocus 4, and our own server on `ws` | Mature. Loro's CodeMirror and Monaco bindings are both older than a year. Hocuspocus's own server acknowledges edits before it stores them, see [Editing together](#editing-together). |
| Monaco binding | Our own | `y-monaco` was last released in July 2024 and has open bugs that affect us. |
| Typst in the browser | typst.ts 0.8.0-rc4 | Incremental compilation in WASM. Only the release candidate has Typst 0.15.1. Tested in [S5](spikes/S5-typst.md). |
| LaTeX in the browser | [realtime-tex](RTEX_MIGRATION.md) for LuaLaTeX, Texyon 0.4.0, and [unitex TeX](spikes/N3a-driver.md), our own engine for LuaLaTeX, for those who choose it | Keeps the document open and redraws only changed pages. Tested in [S2](spikes/S2-texyon.md), which found a [release blocker](#open-risks). |
| LaTeX on a server | latexmk with pinned TeX Live images | Exact pdfLaTeX, XeLaTeX and LuaLaTeX output. |
| API | Hono 5, Zod, Better Auth | Better Auth does not depend on Hono, so 5 works with it. |
| Data | Postgres through Drizzle and `pg` | Metadata, Yjs state and the job queue. |
| Files | Local disk, or S3-compatible storage | Disk keeps small installs simple. |

## Repository layout

```
apps/
  web              browser shell
  desktop          Electron shell
  server           API, collaboration and static files in one process
  compile-worker   sandboxed LaTeX and Typst builds (optional)
packages/
  ui                 shadcn components and theme, no app logic
  app-ui             screens shared by both shells, built from ui
  editor             Monaco setup and language features
  language-latex     completes and explains LaTeX and BibTeX
  server-api         routes, roles and client of the server's API
  monaco-yjs         Yjs binding for Monaco
  project-folder     writes a project into a folder on disk; used by desktop and compile-worker
  project-model      project format, file tree, storage interface
  compiler-api       interfaces, engine selection, scheduling
  compiler-typst     typst.ts driver
  bibtex             BibTeX as WebAssembly for both browser drivers
  compiler-rtex      driver for realtime-tex and LuaTeX (see Licensing)
  compiler-tex       driver for unitex TeX, our own engine (see Licensing)
  compiler-texyon    Texyon driver (see Licensing)
  compiler-node      runs command-line compilers and language servers; used by desktop and compile-worker
  language-typst     completes and explains Typst, with Tinymist
  preview            page viewer for every output format
  workspace          connects storage, editor, compilers and preview behind the screens
```

## Project model

The types and schemas are in `packages/project-model`. Each project is one Yjs document, so every compile sees all files at one consistent point.

```
meta    schemaVersion   number
        target          language, engine and version, as one plain object
        main            file ID of the main file
files   <file ID>       path, and either text (Y.Text) or blob ({ hash, size })
```

- **File tree:** a map from file ID to its full path and either a `Y.Text` or a content hash. Storing full paths means that moving folders at the same time cannot create a loop. Empty folders are not stored.
- **Images and other binary files:** stored outside Yjs under their SHA-256 hash.
- **Target:** which language, engine and version the project needs. With the main file's path it forms the requirement that compilers get. The document stores the main file by ID, so renaming it does not break the project.
- **Schema version:** raised when an older app would misread the document. An app does not open a document with a higher version.
- **Name:** kept in the list of projects and not in the document, so listing projects does not open them.
- **Comments:** a separate Yjs document. Commenters can write there while the source stays read-only for them.
- **History:** every edit with its time and author, and named versions, beside the document. See [HISTORY_PLAN.md](HISTORY_PLAN.md).

Collaborators can write anything into a Yjs document, so everything read from it is checked first. `Project` in `packages/project-model` does that and is the only code that reads or writes these maps. Entries that fail are left out and reported, and never repaired automatically.

### When people edit at the same moment

| What happens | Result |
|---|---|
| Two files get the same path | Both stay. The one with the lowest file ID keeps the path. The other is shown next to it as `refs (1f0c22ab).bib`, with the start of its ID. |
| A file `a` and a file `a/b` | The folder keeps the name, and the file `a` is shown as `a (1f0c22ab)`. |
| One deletes a file, another edits or renames it | The deletion wins. An open editor still has the text and can offer to add it again. |
| One deletes or renames a folder, another adds a file to it | The new file stays, and so its folder. |
| Two rename one file | One of them wins, the same for everyone. A folder's files are renamed one by one. |
| The main file is deleted | The project has no main file until someone chooses one. |
| Someone writes an invalid target or main file | The project still opens, but cannot be built until someone chooses again. |

Every machine works out these names from the document alone. Nothing is written to it, because two clients repairing a clash could undo each other's work. When the other file moves away, the file gets its path back. Renaming either file ends the clash for good. An operation that would create a clash on the user's own machine is refused.

Folders whose names differ only in case are not a clash. Both spellings stay, and on Windows and macOS they are one folder.

### Snapshots

`takeSnapshot` gives compilers all files at one moment, and `diffSnapshots` the changes between two. A binary file whose content is missing is left out and reported.

### Import and export

- **Text or binary:** a file is text if its type is not on a list of binary ones (such as PDF, EPS and PNG), it is at most 5 MiB, and it is valid UTF-8 without zero bytes. Text gets LF line endings and loses a byte order mark at its start. Everything else keeps its exact bytes. A `.tex` file in Latin-1 becomes a binary file, and the import says so.
- **Limits:** 5,000 entries, 50 MiB for one file and 250 MiB in total. A file that is too large is skipped. The other two limits stop the import. They count what is unpacked, not what a zip claims.
- **Skipped and reported:** refused paths, clashes with an earlier file, links, encrypted or damaged entries, `.DS_Store` and `__MACOSX`.
- **Exported zips** mark each file as text or binary in an extra field, so importing one gives the same files again.

### File paths

One function, `parseProjectPath`, checks every path, wherever it comes from. Paths are relative, use `/`, and are converted to Unicode NFC, so that one name has one spelling. The function refuses:

- `.`, `..`, empty names, absolute paths and drive letters
- control characters, and characters that reverse the direction of text
- names Windows cannot store, such as `aux.tex`, `a:b` or `notes.`
- `` ` `` and `$`, because they mean something to a shell, and other tools may put file names into one
- a leading `-`, which a compiler would read as an option
- `.git`, because files in it can run commands, also with invisible characters inside that old macOS disks ignore
- names over 255 bytes and paths over 512 bytes

A [project folder](#project-folder-on-desktop) refuses more names, because other programs see them there.

Two paths that differ only in upper and lower case clash, because Windows and macOS treat them as one file.

### Where projects live

| | Yjs data | Account |
|---|---|---|
| Local project | On desktop SQLite in the app's data folder, in a browser IndexedDB | Not needed |
| Server project | Postgres, with an offline copy on each device | Needed |

The web app works as plain files, without a server, and then keeps its projects in the browser. It says so on its start screen, because browsers can clear their storage. With a server, one list shows the projects of both places, and new ones go to the server unless someone chooses otherwise. Both kinds use the same storage, `@unitex/workspace/indexeddb`, in separate databases.

The web app finds out by itself whether a server is behind it, by asking for `/api/version`. Plain files answer that there is no such file, or with the app's own page. Any other answer that is no version can come from a proxy or a network that wants a sign-in first, so the app takes the server for unreachable and asks again later. It does the same if someone was signed in here before, because their offline copies must not disappear. If a server is down or speaks another API version, the start screen says so and the projects in the browser still open. `connectToServer` in `@unitex/workspace/server` does this, and knows who is signed in.

Two windows with the same project send each other every edit through a `BroadcastChannel`. Each window saves its own edits, a fifth of a second after typing, and at once when the page is hidden. If saving fails, a bar says why and offers a download, the text stays in the window, and the app tries again. A window holds a lock on its open project, so no other window can delete it.

Open tabs, carets, panel sizes, the theme and the chosen engine are kept per device in `localStorage` and never synced. What belongs to a project of a server, such as its open tabs, is kept in its offline copy instead, so that signing out deletes it too.

The desktop app can hold local projects next to projects from [several servers](#servers-of-the-desktop-app). Each server has its own storage on the device, apart from local projects, so a server cannot read or replace a project from elsewhere, and signing out deletes one storage. The list says where each project is, and so does the top bar of an open one.

A self-hosted server may be older than the desktop app. `GET /api/version` never changes and says which API versions the server speaks. The two use the newest version both know, as in `/api/v1/…`, and show a clear message if there is none.

Every storage adapter implements the same three interfaces: a list of projects, Yjs updates, and files by hash. One shared set of tests, `@unitex/project-model/contract`, checks them all.

### Editing together

`apps/server/src/sync` keeps the documents of projects that someone has open, and speaks the protocol of `@hocuspocus/provider`, which the clients use. The address, the close codes and what a client has to know are in `packages/server-api/src/sync.ts`.

This section is about the server. [Offline copies](#offline-copies) is about the browser.

Hocuspocus's own server is not used. It acknowledges an edit once it is in memory, and stores it later. It also applies edits to the one document that all connections share, and Yjs cannot take back one that turns out to be damaged halfway.

- **An acknowledged edit is in Postgres.** The server applies an edit in memory and stores it together with everything that arrived meanwhile. Only then does it acknowledge the edit and send it to the others. If storing fails, or takes 10 seconds, it forgets the document and closes its connections. The clients come back with what was not acknowledged. Until an edit is stored, nobody else gets it, and neither does a build.
- **"Saved" is a count.** The provider counts its edits, and the server answers each one that it stored. This is only right if the provider doesn't queue what it cannot send, see `packages/server-api/src/sync.ts`. `sync-saved.test.ts` checks it on a bad network. Set `UNITEX_SYNC_ROUNDS` to have it try for longer.
- **Tables:** `document` has one row for each project and kind, with a state and the number of the last update. `document_update` has the updates since that state, one row for each edit with its time and author. They are merged into the state after 2,000 updates, when they are large or slow, or when nobody has the project open. A document that nobody has open leaves the memory.
- **One server process for each database.** Two would not send each other edits. Every write names the last update that the process knows. If there is a newer one, it stores nothing, logs that something else wrote, and loads the document again, so nothing is lost.
- **Opening is as fast as the edits were.** Yjs can need a thousand times longer for the same edits in another order, and merging changes the order. So the server first tries how long the merged state takes to load, and keeps the updates as they are if that is over 2 seconds. It loads them in the order they came, and sends them so to a client that has nothing of the document.
- **The first content** of a new project comes from a client, because that knows the language and the files: `POST /api/v1/projects/<id>/document`. Only the first one counts. Until then the server ignores edits.
- **Who may stay:** every 2 seconds, the server asks the database about the session and the role of everyone who is connected. This also finds what `reset-password` did in another process. If the database does not answer for 5 seconds, all connections end. A changed role applies without a new connection.
- **People who only read** may still send edits, because the editor repairs carriage returns when it opens a file. The server ignores these edits and keeps the connection.
- **Who is there** is never stored. Each connection shares the file that its window shows and its selection. The server adds who it is: the account's ID and name, a colour, and whether they only read. Everyone who may open the project is shown to the others, viewers too, with their carets.
  - **Colours** come from the server, so everyone sees the same. All windows of a person have one colour, and no two people share one until there are more than six.
  - **Who is who** is also up to the server. It gives each connection an ID that the others see, and tells nobody the one that a client chose. Otherwise someone could take over the ID of a person whose connection was lost.
  - **Your own other windows** are not sent to you, so nobody meets themselves.
  - **Hidden windows** stay in the list. Browsers hold up their timers, so an answer to a ping also counts as a sign of life.
- **A new name or role** makes the server send `PROJECT_CHANGED` to those who have the project open. The app then asks for both. Several changes within a second are one message.
- **Builds** call `snapshotWith`, which waits until the server has the edits in the client's snapshot. Someone who only reads can have repairs that the server never takes, so their client must not wait for those.

Limits, because a collaborator can send anything:

| What | Limit | Beyond it |
|---|---|---|
| Document with its history | 20 MiB, and 500,000 pieces and values | Only deleting works |
| Applying one edit | 2 seconds | It is refused |
| Applying all edits | 5 seconds | Only deleting works |
| Messages of one account | 200 a second, after a reserve of 1,000. Large and slow ones count more. | The server reads more slowly |
| Connections | 20 for each account, 100 for each project | Refused |
| Unsent data for a slow reader | 30 MiB | Disconnected |
| Presence | 16 KiB | Disconnected |
| People in one presence message | 1, as a client speaks for itself | Ignored |

Yjs makes a piece whenever someone starts to type at another place. Pieces decide how much memory a document needs, about 270 bytes each. 1 MB of text, typed with many corrections, has about 130,000 of them. A piece can also hold a list of values, such as numbers and objects, and each of these counts like a piece. Yjs has no limits of its own, and compares each piece with all others at the same place, so 140 KB made for it would keep the server busy for half a minute.

An edit that is damaged, too expensive, writes the schema version or has kinds of content that the project model never uses is refused, and its connection closed. The server then loads the document again, which the others do not notice.

### History of local projects

Projects on this computer record [what happened to them](HISTORY_PLAN.md), in IndexedDB and in SQLite alike. `packages/project-model/src/local-history.ts` has what both share, and `memory.ts` is the version to read.

- **Three places for a document:** the merged state, the updates after it with their times, and the parts of the history. Compacting moves the updates into the parts and replaces the state, in one transaction. So the state never gets into the history as if someone had just written it, and after a crash the updates are in one of the two places. The last part grows until it covers ten minutes or ends at a named version.
- **Bytes are opaque to storage, except here.** Compacting with `keep: "history"` and reading the history need Yjs updates. If they cannot be read, compacting fails and changes nothing.
- **Folding** a history of more than 32 MiB takes a few seconds. It runs in short turns after the compaction, on the page in a browser and in the storage worker on desktop, so typing and storing go on. It replaces the parts only if that makes them [much smaller](HISTORY_PLAN.md#what-is-kept), and if they are still those that it read. If they are not, or if the app ends before, the next compaction starts it again.
- **Databases of version 1** get the new places when they open, without reading any document. That is one transaction, and quick however large the projects are. Their updates have no time. Together they are the first part, with only the text that is still there, at the time when the project was last changed. It is written when they are compacted, and until then worked out when someone asks.
- **Offline copies** use the same storage with `keep: "nothing"`, which deletes what it replaces.
- **Binary files** stay while a part mentions them. If a history cannot be read, no file is deleted.

### History on the server

The server keeps what happened to each project, as [HISTORY_PLAN.md](HISTORY_PLAN.md) describes it. `sync/documents.ts` records it, and `sync/history.ts` reads and folds it. The live document knows nothing of it.

- **The author of an edit** is the account of its connection, or of the request for the first content. Its time is when the server applied it.
- **Merging moves updates into the history.** The updates that a merged state replaces become rows of `document_part` in the same transaction. The state also contains edits that are still in the queue, so that transaction stores them too, with their own numbers. After that they are acknowledged and sent to the others like all others. So the state never has an edit that the history lacks.
- **What cannot be applied yet is not recorded.** If an edit builds on others that are not here, the server takes in only the rest and asks for what is missing. So a part never depends on something outside of the history and its own window.
- **Named versions** are in `document_version`. Naming, merging and the end of folding hold the row of the document, so a version always names the end of a window.
- **Visits** are in `project_member`: when the last connection of an account closed, and the same for the visit before. If the server crashes, that visit is not noted, and people see more changes than they have to.
- **Accounts that are deleted:** what they wrote and their versions stay, without a name. The rows keep the old ID, which the server gives to nobody. They do not refer to the account, so that storing an edit never fails because its author was just deleted.
- **Deleted projects** lose their history at once.
- **Binary files:** the clean-up deletes only files that no project has, and a project keeps all its files until it is deleted. `filesOf` also lists those that only the history mentions, for whoever wants to delete more.
- **Projects from before** begin with one part that has their merged text, from their creation to their last change. Updates that were not merged yet have the last change as their time. Neither has an author.
- **`completeSince`** is the moment from which on nothing is missing, as for local projects: the last one before the history began, or the end of what was folded.

People who only read get the history folded at the named versions and the present. The server makes that when they ask, and keeps the last one for a minute if it is under 8 MiB.

| What | Limit | Beyond it |
|---|---|---|
| History of a project | 32 MiB, and twice the merged document | The oldest half of what is not folded yet is folded |
| Named versions | 200, and none while the history is over 128 MiB | Refused |
| Folding | One history at a time, for limits and for readers | The others wait |
| Folding one history | 2 seconds for one part, 20 seconds in all | The history stays as it is for a day. Readers get an error, and for ten minutes at once. |
| Reading a history | One request at a time for each account, which counts like messages of its size | It waits, or gets status 429 |

Folding lets others have a turn every 50 ms and writes in a transaction of its own. If someone names a moment in that half meanwhile, it starts again. Text at named versions cannot be folded away, and folding ordinary typing can even make it larger. So the result is only taken if it makes the history [much smaller](HISTORY_PLAN.md#what-is-kept). Otherwise the history stays complete and over its limit, and folding is tried again when it has grown by a quarter. The server keeps that size in memory, so after a restart it tries once more. `getHistoryParts` returns both the summary and the parts from one snapshot query (reading parts inline up to 1 MiB, and streaming larger histories 1 MiB at a time), gzip-compressed as a stream when accepted.

Measured on Linux in the server's container with 256 MB of memory and 512 MB of swap, like the beta. The container alone needs about 55 MiB. "Large" is a book of 1 MB that was rewritten in 156,000 edits, with 20 named versions and a history of 34 MiB. "Extreme" has a document of nearly 20 MiB with 400,000 pieces, and a history of 69 MiB:

| What | Large | Extreme |
|---|---|---|
| Sending the history to an editor | 0.3 s, 112 MiB | 0.5 s, 138 MiB |
| Folding all for a reader | 2.4 s, 180 MiB | 3.3 s, 257 MiB and 10 of swap |
| Folding the oldest half | 201 MiB with the document open | 2.1 s, 231 MiB |

Starting on a database with 300 older projects and one of nearly 20 MiB took 3 seconds and 60 MiB with the migration. Merging 2,000 edits takes 0.1 s.

A document of the extreme size does not fit well into this memory, whatever its history. Merging its edits needs a second copy of it, swaps, and is put off after 2 seconds, so its edits stay in the database one by one. While it is open, folding would swap too, and that is what the limit of 20 seconds is for. The server stays up, but others wait for seconds. More memory helps.

### Offline copies

`openServerDocument` in `packages/workspace/src/server` opens a project on a server. It gives the window the same as for a project in the browser, and the facts about the connection.

- **One database for each server and account** holds that account's list of projects, and the text and files of those it has opened here. A project opens from there at once, and the server sends what is new. One that was never opened on this device needs a connection.
- **What is unsent** is everything the server is not known to have. For the text, the copy has a list of the Yjs edits that the server has. It only ever grows, by two facts: the server sent an edit, or it acknowledged all that was waiting. Windows add to the same list, so an old window cannot undo what another one knows. The list is written before the text that the server sent, because the page can end in between, and the text would then seem to be unsent. For files, it is the hashes that the server said it has. A file counts as unsent while that is not known. The app still knows all this after a restart. The list of projects marks those with unsent changes, and sends them without opening them.
- **Each window has its own connection.** The server ties a caret to its connection, and a browser may freeze the window that others would depend on. Windows also send each other their edits, so they stay the same offline, and one can send what another could not. If such an edit builds on one that is not here yet, Yjs would hold it back, and add it as soon as anyone brings the missing one. If the server did, the edit would seem to come from there and would never be sent. So it waits outside of Yjs, counts as unsent, and is only ever added as an edit of a window. If it came from the server in the first place, there is nothing to send, and it does not count.
- **An edit can wait for one that nobody has,** if a window ended before it stored or sent it. The app asks the other windows and looks in the database, again and again. After five times in vain, which takes half a minute, and once the server has sent all that it has, the edit is stuck. The app says so instead of "Sending changes", and offers the text in it and to discard it. Until the person does that, it stays in the database and counts as unsent. Discarding deletes only this edit, in the database and in every window, because each could store it again. Downloads of the project have its text in a file of its own, `changes-not-added.txt`.
- **When to connect** is decided in `link.ts`. After a loss, the client waits for a random time of up to 5 seconds, then longer each time, up to 30, so that not everyone returns in the same second. Being online again, waking up and coming back to the window make it try at once. If the browser says that it is offline, the client asks the server at once, and gives the connection up if nothing answers. A server on the same computer still does. The server pings every 10 seconds. After 25 seconds without anything from it, the client gives the connection up and starts a new one. It waits longer for the first content, which can be one large message.
- **Short losses go unmentioned.** For 6 seconds, the top bar shows neither "Reconnecting" nor that the others are gone, because the first new attempt starts within 5. Without a network it says so after 2. The time counts from when all was well, so a connection that comes and goes shows too. Carets go at once, because they would be wrong. `watchPeople` in `people.ts` makes one person of all windows of an account.
- **Before each connection** the client asks who is signed in. Only the account of the copy may send its edits.
- **Files** are uploaded and downloaded by hash. All windows together upload two at a time. Until a file has arrived, the preview says that it is missing. It builds again when the file is there. If the files are in a bucket, none passes through the server. A download is redirected to a signed link into the bucket, whose origin the page's policy then allows. For an upload, the app first says how large the file is and gets a link for just that many bytes. Then it says that the file is there, and the server asks the bucket for its size. The desktop app does the same in its main process, see [Servers of the desktop app](#servers-of-the-desktop-app).
- **Nobody checks the hash of such an upload** except whoever downloads it, because few buckets can. So each project has a folder of its own in the storage. Two projects with the same file store it twice, and wrong content harms only the project whose editor sent it.
- **People who only read** get an editor that takes no input. What the editor repairs by itself stays in their window. If someone loses the right to edit, what they had not sent stays in their copy. The app offers to download it, and sends it if they may edit again.
- **Losing access** or the project deletes the copy. If it has unsent changes, it stays until the person has downloaded or deleted them.

Signing out deletes the account's database, and closes its projects in all windows. If something is unsent, the app first asks, and offers a download. For that it asks all windows of the server, which first store what is open in them and then answer. Each holds a lock, so the app knows whose answer is missing, and waits once for up to 3 seconds. A window that the browser has put to sleep does not answer. The app then says so and asks before it signs out, because there may be something unsent in that window. If the session ends by itself, projects with unsent changes stay until that person signs in again, and all others are deleted.

One function, `sweep` in `account-copies.ts`, deletes these databases. It looks again just before it deletes, because it may have waited for a window to close, and the person may have signed in again. From the moment someone signs out until all is deleted, no window can open their database, also if they sign in again. A window that hears of it too late deletes what it has created. Other accounts never see what stays, or its names. The sign-in page only says that something is waiting.

The app itself opens offline through a service worker, `apps/web/vite/service-worker.js`. It keeps the code of the app, about 10 MB, and each engine and font once it was used. A page still comes from the network if that answers within 4 seconds, so a new version arrives as before. The worker keeps nothing that is not what it asked for, such as the sign-in page of a network in place of a script. Each version of the app has a cache of its own. A new one waits until no window runs the old one, because the server has only the new files. An installation that breaks off deletes what it had. TeX Live packages are not kept, so a LaTeX project that needs more than Texyon contains cannot build offline after a restart. Neither can one with realtime-tex or unitex TeX, unless the browser still has the files in its own cache.

### Project folder on desktop

The app writes ordinary files to a folder so that local compilers and other programs can read them. There are two such folders: one that the person can pick for a project, and one in the app's data [for its builds](#compilers-of-the-computer). In the first version this is one-way. `packages/project-folder` does it, for Node only.

```ts
const opened = await openProjectFolder({ folder, project: id, records })
if (!opened.ok) return opened.problem // "missing", "taken", "busy", …
await opened.folder.write(snapshot.files, { unavailable }) // the whole project
await opened.folder.apply(changes) // or what changed since
await opened.folder.check() // what others have changed
```

- **Whole files.** A file gets its content under a temporary name and is then renamed, so a compiler sees the old or the new one. Files that stay the same are not touched. Nothing is ever executable.
- **What was written** is recorded with its hash in SQLite in the app's data (`records`), before and after each write. A record in the folder could be forged by whoever the folder comes from, and would travel with a copy. After a crash the app knows its own files again and deletes its temporary ones. A write or deletion that fails leaves the record as it was. `records: null` is for a folder that is thrown away, as on a build worker.
- **One writer.** The lock is one of SQLite's, so it ends with its process. A folder belongs to one project, and projects cannot be inside each other's folders. Apps with separate data, such as two installations, do not see each other's locks and treat each other's files as someone else's.
- **Conflicts.** A file that was changed, deleted or replaced, or was there before with another content, is left alone and reported with the hash of what is there. `settle(path, hash)` allows replacing or deleting exactly that version. To take it over, `read` it, store it in the project, `settle`, and `write`. `release` leaves a file to the person that the project has deleted. A file that was there before with the project's content is updated, but never deleted without `settle`. The same goes for an empty folder that the app did not make itself.
- **No watching.** `fs.watch` misses changes on network disks and some systems. `write` looks at each file that it changes, and again at those that had a conflict or failed. `check` looks at all of them, and is meant for when the window gets the focus and before a build. With 500 files it takes about 15 ms.
- **Not written, but reported:** names that start with `.` or `-`, `latexmkrc`, `texmf.cnf`, `desktop.ini`, `HEAD`, and types that Windows runs or loads, such as `.exe`, `.bat`, `.dll`, `.lnk` and `.url`. Other programs act on such files without being asked. `src/names.ts` has the list and the reasons, and a few more for Windows. Of two files whose paths cannot exist together everywhere, such as `a.tex` and `A.tex`, only the first is written. The home folder and those around it are refused as project folders, because a project could put files there that the system runs.

**Links.** Paths come from collaborators, and the folder can come from anywhere, so a link in it is never followed, also not to read. A link that another program puts there during a write does not lead out either, except in the two cases in the last rows:

| System | How a folder stays the same one |
|---|---|
| Linux | It is opened, and everything in it is reached through `/proc/self/fd/<n>`. |
| macOS 15.2 and later | Through `/.nofollow/.vol/<device>/<inode>`. macOS turns this into the ordinary path and then follows that, all in one call. `/.nofollow` makes it refuse a link anywhere on the way. A program can still exchange the folder for another ordinary folder between the two. A step then happens in that one, which is at the place of ours at that moment. By its source, newer macOS can also follow a link if the folder moves away and a link takes its place during the call, and the path has 256 bytes or more, so for names of about 220 bytes. |
| Windows | A file in it is open meanwhile, so Windows renames none of the folders around it. Windows deletes that file by itself. |
| macOS 15.2 and later, on disks without `/.vol`, such as exFAT | Each folder on the path is compared right before every step, and `/.nofollow` refuses links during it. The time to exchange two ordinary folders is a little longer. |
| macOS before 15.2 | Through `/.vol` alone, or the comparison where that is missing. A link that appears in the middle of a call is followed, so a program that hits that moment can lead a step outside. |
| Linux without `/proc` | The comparison alone. A program that exchanges folders right after it can lead a step outside. |

A collaborator controls only names and contents, and can make neither links nor changes at a certain moment. The table is about other programs. One that runs as the same person could write anywhere by itself.

**What can still be lost.** Within the folder, new files and deletions have no gap. The table above says when a step can happen in another folder. When the app replaces a file, there are two system calls between the last look and the rename, about 10 microseconds. A program that puts its own new file there by renaming at that moment loses it. A program that writes into the old file does not, because the app looks at it again afterwards and puts it back. If a program keeps the old file open and writes much later, it writes into a file that no longer has a name. Disks without hard links, such as exFAT, have the 10 microseconds for new files too, and changes to the old file in them are lost.

**What the person sees.** The page follows the project and has the picked folder written half a second after an edit, and at once when the window closes. The folder only gets what the app has stored, so that a project that opens again is never older than its folder. For a project of a server, that means stored in the offline copy or confirmed by the server. So the folder also follows without a connection, and with a full disk while the server takes the edits. When the copy is deleted, such as after signing out or losing access, nothing more is written. The folder keeps what it has. Someone who may only read a project can have a folder for it, but cannot take changes from there into the project. The page has the folder checked when the project opens and when the window gets the focus. Files that differ are listed in one dialog, and stay as they are until the person decides for each whether the project's version or the one in the folder stays. An answer counts only for the version that was shown. If the folder is gone, belongs to another project or cannot be written, a bar says so, and nothing is created elsewhere. The settings on this computer list the files that are not written.

A build reads the files while it runs. So the [compiler runner](#running-local-compilers) tells the folder what to hold, waits until that is written, and expects no change until it asks for the next one. This is all that it knows about the folder:

```ts
interface ProjectFolder {
  readonly root: string;
  write(files: ReadonlyMap<ProjectPath, FileContent>): Promise<void>; // all files
}
```

### Sharing a local project

The person picks a server where they are signed in, and the app uploads the project. The copy is a new document with the current text, because the edits of the old one contain everything that was ever deleted.

Files and text go to the server in parts of an upload that nobody sees. The last request turns it into a project, all of it or nothing. If something fails, the app deletes what it created on the server, which also deletes by itself what nobody finished within a day. The upload can then be repeated. The original always stays. Once the copy is complete, the app asks whether to delete it. Importing to the server and creating a project there work the same way.

## Compiler API

A plain `compile(files) → pdf` would waste engines that keep a document open and update single pages, so the API is built around sessions.

```ts
interface CompilerDriver {
  id: string; // "texyon", "typst-wasm", "latexmk"
  language: "latex" | "typst";
  probe(): Promise<EngineInfo>; // version, exact targets, what is missing
  open(project: ProjectSnapshot, options: BuildOptions): Promise<Session>;
}

interface Session {
  update(changes: FileChange[]): void;
  compile(request: CompileRequest): AsyncIterable<CompileEvent>;
  export(format: "pdf"): Promise<ExportResult>; // PDF and its diagnostics
  cancel(): void;
  close(): Promise<void>;
  // Only on sessions that can:
  sourceToPage?(location: SourceLocation): Promise<PageBox[]>;
  pageToSource?(location: PageLocation): Promise<SourceLocation | null>;
  commands?(): Promise<CommandInfo[]>; // for LaTeX completion
  drawPages?(pages: number[], scale: number): Promise<PageImage[]>; // bitmaps
  prepare?(location: SourceLocation): Promise<void>; // the caret rests here
}

interface CompileRequest {
  revision: number;
  viewport?: PageRange; // finish these pages first
  scale?: number; // for bitmaps
  fullPreview?: boolean; // the viewer is empty
}

type CompileEvent =
  | { type: "progress"; stage: "queued" | "loading" | "running" }
  | { type: "log"; text: string }
  | { type: "diagnostics"; items: Diagnostic[] }
  | { type: "preview"; revision: number; output: Preview }
  | { type: "failed"; revision: number; reason: "crash" | "timeout" | "memory"; detail: string }
  | { type: "failed"; revision: number; reason: "missing"; detail: string; missing: MissingItem[] }
  | { type: "cancelled"; revision: number }
  | { type: "done"; revision: number; ok: boolean };

type Preview =
  | { kind: "svg-pages"; full: boolean; complete: boolean; incomplete: boolean; pageCount: number; pages: SvgPage[] }
  | { kind: "bitmap-pages"; full: boolean; complete: boolean; incomplete: boolean; pageCount: number; pages: BitmapPage[] }
  | { kind: "drawn-pages"; full: boolean; complete: boolean; incomplete: boolean; pageCount: number;
      fonts: DrawnFont[]; images: DrawnImage[]; pdf?: Uint8Array; pages: DrawnPage[] }
  | { kind: "typst-vector"; full: boolean; data: Uint8Array }
  | { kind: "pdf"; data: Uint8Array; synctex?: { data: Uint8Array; root: string } };
```

The full types, with their rules, are in `packages/compiler-api`. The main ones:

- **Events:** `done`, `failed` or `cancelled` ends every compile. `done` with `ok: false` means the document has errors. `failed` means the engine could not judge it, and the session must be closed.
- **Diagnostics:** each list replaces the one before it. A file is either a path in the project or, for a package inside TeX Live, a name that is only for showing. Drivers translate, so no sandbox path gets out.
- **Previews:** one compile can send several, such as visible pages first. All but PDFs contain only what changed, so the viewer applies every one in order. `complete` says that no more pages follow. `incomplete` says that the engine knows it left something out of a page.
- **Revision:** the session's owner, the scheduler, counts its updates. `compile` builds the files as they are when it is called, and its events repeat the number. A result with a lower number than the current one is late: it is shown, but not stored or exported.
- **Units:** lines and columns count from 1 and pages from 0. Places on a page are in big points (1/72 inch) from the top-left corner.
- **Working folder:** every engine runs in the project's root folder, so `\input` paths mean the same everywhere.
- **Binary data** is `Uint8Array`. A `Blob` does not cross Electron IPC or a WebSocket.

Texyon's live pages are images without text. To select or search text, the viewer switches to the full PDF from `export`.

Those pages can also lack text that the PDF has, because Texyon cannot draw some fonts yet, nor EPS figures, shadings and transparency groups. The preview is then `incomplete`. Only the form fields of `hyperref` are missing without a sign. The app says so, and offers the PDF and any exact local or server engine.

`@unitex/compiler-api/fake` is a scripted driver for tests. Every driver passes the same tests, `@unitex/compiler-api/contract`.

A **driver** knows an engine. A **host** knows where it runs. The same interface crosses three transports:

| Host | Transport | Drivers |
|---|---|---|
| Browser | Web Worker | Texyon, realtime-tex, unitex TeX, typst.ts |
| Desktop | Electron IPC | latexmk, Typst CLI, custom           |
| Server | WebSocket | latexmk, Typst CLI |

Workers and Electron send the session's calls as messages. A WebSocket frame holds the length of the JSON (4 bytes, big-endian), the JSON, then all binary data in order. Bitmaps stay in the browser.

On the way to a unitex server, only build requests and events cross the WebSocket. The server already has the files, the main file and the engine from the document.

Compilers read project text from Yjs, not from Monaco, because collaborators can edit files that are not open in the editor.

### Jumps between source and page

A PDF with SyncTeX data needs neither its session nor the `synctex` command for jumps. `readSynctex` in `@unitex/compiler-node/synctex` reads the data once and then answers both ways. It runs in Node and in browsers. It is for the drivers that run latexmk, and for the viewer when a server built the PDF.

- **Agreement:** the answers are those of the `synctex` command, except where another one is better for people. `test/generate-synctex.ts` records what the command says about the samples and about a document whose words name their own line.
- **From page to source,** a click on a word gives the line of the space after the word. The command prefers the space before it, which is often still the line above. A click on blank paper or on the page number gives the nearest text, and not the line where TeX finished the page.
- **From source to page,** the first box is where the text of the line starts. The command puts the box with the most material first, which can be in the middle of a paragraph. A line that prints nothing leads to the nearest one within 50 lines that does.
- **Files:** the caller names the project's files, and no other path is ever returned. Text from files that TeX wrote, such as the bibliography, leads to the last place in the project before it.
- **Limits:** SyncTeX knows lines but no columns. The data can come from someone else's build, so its unpacked size and number of records are limited. Data that breaks off gives the pages before the break.

### Choosing an engine

The project says what it needs. Each machine decides how to provide it.

```ts
type Requirement =
  | { language: "latex"; engine: "pdflatex" | "xelatex" | "lualatex"; texlive: string; main: ProjectPath }
  | { language: "typst"; version: string; main: ProjectPath };
```

`probe` lists the targets that a driver builds exactly. A driver that cannot tell its TeX Live release never counts as exact.

| Slot | Order tried |
|---|---|
| Live preview | User's override, browser, local toolchain, server |
| Final build | User's override, matching local toolchain, matching browser engine, server |

If nothing matches exactly, the app offers what is available and labels the result **approximate**. Texyon is based on XeTeX, so its preview of a pdfLaTeX or LuaLaTeX project is always approximate. realtime-tex and unitex TeX build LuaLaTeX exactly. Of engines that do equally well, a project gets the first one in `apps/web/src/engines.ts`, and that is realtime-tex. The PDF comes from the engine of the preview if no other does better, so that only one holds its memory. The app never switches engines silently. New LaTeX projects ask for LuaLaTeX. Existing projects keep their settings. If the server lacks the TeX Live files that both need, Texyon gives an approximate preview. A preview made by one of these two for another engine carries a notice, even if the final PDF can be built exactly. Only people who can edit get a link to the project settings.

On import, a supported `!TeX program` comment in the main file takes precedence over a literal `$pdf_mode` assignment in a root `latexmkrc` or `.latexmkrc` (1 for pdfLaTeX, 4 for LuaLaTeX, 5 for XeLaTeX). For mode 1, a literal command in $pdflatex can name another engine. Otherwise the app looks at the class, packages and engine checks in the preamble. Older font packages, inputenc and IEEEtran suggest pdfLaTeX. With no hints, the app chooses LuaLaTeX. After import the saved target takes precedence over magic comments. It never runs the configuration file.

On desktop, the built-in latexmk preset offers only the TeX engines found on the program search path. If just one is installed it can build an approximate preview for another, with a way to change the project settings.

`chooseEngine` applies these rules, in `@unitex/compiler-api/choose-engine`:

- **Live preview** goes by place alone, so an approximate browser engine comes before an exact local one. **Final build** tries the server before any local or browser engine that does not match. Within one place, exact comes first.
- **An engine is left out** if its probe fails or does not answer in 10 seconds, or if something it needs is missing. The app says which and why. Unitex TeX learns only when it is opened that the server lacks its format, so that nobody else waits for the answer. The preview then says so and offers another engine, and the menu does not offer this one until the format is there.
- **If the user's override cannot build now,** nothing is chosen. The user picks another engine or drops the override.
- **A running engine changes only when the app asks for it.** A new choice, or an offer after a failure, is shown first.

### Building the right version

A server build request carries a Yjs snapshot of the client's document: its state vector and its deletions. The state vector alone is not enough, because deleting text does not change it. The server waits until it has those edits, then takes its own snapshot. Users always build what they see.

Each session has at most one compile running and one waiting, and newer edits replace the waiting one. Engines that start from scratch, such as latexmk, run after a pause in typing or on demand.

The scheduler, `@unitex/compiler-api/scheduler`, sees to this and is what the screens talk to. The live preview and the final build each have one. A running compile is not stopped before it has shown the pages in view, or steady typing would never show a preview. After that, newer text goes first, and the other pages wait for a pause. Newer text also stops a build that shows nothing for 20 seconds, or for twice as long as the last one took, because the document may have an endless loop. The next build gets twice as long, so a slow document still shows while someone types. The person can stop a build with its button. An engine that does not stop is closed and started again.

An export is of the text at the moment its work starts. Edits made meanwhile wait until it is ready, so it is never late, and other people's typing cannot hold it up.

The [driver for our own TeX engine](spikes/N3b-live-edits.md) is still outside the app. It prepares the cursor paragraph and sends the changed page in view as soon as it can draw it, also with [images and drawings](spikes/N5-drawings.md#the-driver). A matching page boundary can let it keep later pages provisionally. For [horizontal Chinese and Japanese documents](spikes/N3c-cjk.md), the driver also compares the Lua parameter stack and font state. For [language and font packages](spikes/N3d-packages.md), it checks the expanded setup and compares Polyglossia’s language IDs, French spacing and LuaVlna’s initials buffer at shipout. Unreviewed Lua, changed values needed later or a changed file read back at close can prevent a stop. The engine counts saving a local definition for restoration as a read. Even a page of prose can therefore depend on a temporary macro saved by LaTeX’s output routine. The driver continues after a pause, checks the kept pages and runs the reference tools and any further passes before reporting completion. Export goes through PDF close on a separate run.

### Caching

- **Finished builds:** the key covers file contents, toolchain, options and the current date, because documents can print `\today`. Collaborators share results. "Rebuild" skips the cache.
  - The date is the local day of the machine the engine runs on, because that is what TeX and Typst print. So the server makes its own keys, and names the time zone if its build container has another one.
  - Only a build that ended without errors is stored, and only if the day did not change meanwhile.
  - A key names contents and not the project, so shared storage must keep projects apart.
- **LaTeX auxiliary files:** kept per project, LaTeX engine, release and toolchain. A clean build discards them.

### Errors

| Kind | Example | Response |
|---|---|---|
| Document | Undefined command | Mark the line and keep the last good preview |
| Engine | Crash, timeout, out of memory | Restart and retry once, then offer another engine |
| Setup | Missing package, font or toolchain | Say what is missing and how to fix it |

- **One retry:** the next one is allowed once newer text than that of the retry was built, or when the user compiles, exports or restarts. So a project that always crashes cannot loop.
- **After a reported engine failure,** an edit gets one attempt, after a pause in typing, because it may have removed the cause.
- **After a setup problem,** nothing runs until the user asks, because typing installs nothing.
- **A driver that breaks the interface's rules** counts as crashed.

### Custom toolchains

Any command-line compiler can be described in a manifest:

```json
{
  "id": "my-texlive",
  "language": "latex",
  "probe": ["pdflatex", "--version"],
  "version": "TeX Live (\\d{4})",
  "build": ["latexmk", "-norc", "-r", "{latexmkrc}", "{engineArgs}", "{shellEscape}", "-synctex=1",
            "-file-line-error", "-interaction=nonstopmode", "-outdir={out}", "{main}"],
  "engineArgs": { "pdflatex": ["-pdf"], "xelatex": ["-pdfxe"], "lualatex": ["-pdflua"] },
  "shellEscape": { "off": ["-no-shell-escape"], "on": ["-shell-escape"] },
  "output": "{out}/{jobname}.pdf",
  "synctex": "{out}/{jobname}.synctex.gz",
  "diagnostics": "latex-log"
}
```

`version` finds the TeX Live year or Typst version in what `probe` prints. The program itself cannot contain a placeholder, so a project cannot choose it.

Manifests are read only from the app's own configuration folder. Their schema has a separate entry point, `@unitex/compiler-api/toolchain`, and everything synced refuses unknown keys, so a manifest cannot travel with a project.

`{latexmkrc}` stands for a configuration file of the app, not of the project. A manifest that runs latexmk must have `-norc` and `-r {latexmkrc}`, or it is refused. `readManifests` reads the folder and lists each file it cannot use, with the reason.

We ship two presets, in `packages/compiler-node/src/presets/`:

- **latexmk,** with TeX Live or MiKTeX. The version is TeX Live's year, or the number of MiKTeX, which makes every match approximate, as does a TeX Live before its release. MiKTeX's programs get `--miktex-disable-installer`, so that a build opens no dialog and downloads nothing. BibTeX, Biber from 2.22 on, MakeIndex and the package `glossaries` work. Its lists are sorted by MakeIndex directly. Lists that need xindy, or that a document defines itself, stay empty.
- **Typst CLI.** `--root .` keeps it from reading outside the project's folder. It uses the fonts of the project and of the system, and the packages of the person who runs it. Typst in the browser stays the default for the live preview.

There is no preset for Tectonic.

### Running local compilers

`packages/compiler-node` turns a manifest into a driver, for one project folder:

```ts
const driver = createToolchainDriver({ manifest, folder, outputFolder });
```

- **Finding programs:** in the folders of `PATH`, but never in the project, the output folder or the current folder. The desktop app also leaves out the folders of all projects. On macOS also where a terminal would look, because an app started from the Dock gets a short `PATH`. On Windows only `.exe` and `.com`, because batch files need `cmd.exe`, which reads commands out of arguments.
- **Arguments:** each placeholder is filled in once and stays one argument, whatever characters it has. A file name that would be read as an option is reported as a problem of the document.
- **Environment:** a short list of variables is passed on, in `environment.ts`. It has the person's own folders, language and time zone. Secrets and variables that change how a compiler works stay out. Only Typst gets proxy settings, for its packages.
- **latexmk** gets our configuration, which makes it start its tools without a shell. The probe checks that this works with the installed version, and otherwise the toolchain cannot be used. Versions from 4.75 on were tried. The person's own `.latexmkrc` is not read.
- **One build at a time** for each project folder, also with several sessions.
- **Stopping:** cancel, the time limit, `close` and the end of the app stop everything that the build started. On Linux and macOS each build is a process group, and a small guard process ends it even if the app crashes. On Windows `taskkill /T` ends the tree. If the app crashes there, a build runs on until it is finished.
- **Output folder:** in the app's data, never in the project. It has one folder for each engine, toolchain version and choice about shell escape, so auxiliary files never mix. It stays between builds, and is emptied for a clean build and after a build that was stopped, also by a crash. Nothing in it is trusted: links are not followed.
- **Fonts:** TeX normally keeps an index of fonts and fonts it made in the person's own TeX folder (`TEXMFVAR`). A build may read them there, but writes new ones into its output folder. That copies an index that exists. Someone who has never used LuaLaTeX waits about 15 seconds at the first LuaLaTeX build of each project. Stopping a build does not throw this away.
- **Limits:** 16 MiB printed, 1 GiB in the output folder, 256 MiB for the PDF, and the time from the build options. More than that counts as a crash of the engine.
- **SyncTeX:** the preview carries the data and the session's `previewFiles` the paths, for `readSynctex`.

Only Linux with TeX Live was tested so far.

#### Compilers of the computer

The desktop's main process runs them, for local projects and those of servers alike, and the page has a `CompilerDriver` for each that sends the calls of its sessions through `callCompiler`. `connect-page.ts` answers them. The sessions end when the page does.

- **Builds never use the folder that the person picked.** Each project has one in the app's data, `builds/<project>`, with the server's ID in the name if it is on one, with `files` and `output`. So files that others changed there neither stop a build nor get into it, and saving never waits for a build. What a build changed in `files` is put back before the next one.
- **Finding them:** the main process has the descriptions, and tells the page only their IDs, names and languages. A `.json` file in `compilers` in the app's data adds one, or replaces the preset with the same `id`. A description that cannot be used is shown with the reason.
- **If there is none** for the project's language, the preview says what to install on this system, with a link. The settings show each compiler with its version, or why it cannot be used.
- **Shell escape** needs a yes in both places. The page puts it into the build options, so the caches stay apart, and the main process turns it off unless the person approved it. Taking the approval back stops the project's builds at once.
- **SyncTeX** is read in the page, with `@unitex/compiler-node/synctex`.

## Interface

The interface uses shadcn/ui with preset `b27GcrRo`:

| Setting | Value |
|---|---|
| Style | Rhea |
| Primitives | Base UI |
| Colours | Neutral for the base, theme and charts |
| Icons | Lucide |
| Font | Geist, for headings too. The preset has Inter. |
| Radius | Default |
| Styling | Tailwind CSS 4 with CSS variables |

Create the workspace with:

```sh
bunx shadcn@4.24.1 init -t vite --monorepo -b base -p b27GcrRo -n <name>
```

This creates a new `<name>` folder. The parent folder must not contain a `package.json`, or the command fails. It produces `apps/web` and `packages/ui`, and we add the other packages to it.

- **Components:** add them with the shadcn CLI, into `packages/ui`. `app-ui` and `preview` import from there and don't define their own buttons or dialogs.
- **Tailwind sources:** the generated CSS scans only `apps` and `packages/ui`. Add `@source` lines for `app-ui`, `editor`, `preview` and `workspace`, or their styles will be missing.
- **Offline:** Geist and Geist Mono are installed as packages, so no font is fetched from the internet.
- **Extra colours:** the preset is almost entirely grey. `globals.css` adds colours for six collaborator cursors, warnings, exact and approximate builds, and the icons of three kinds of files, and nothing else. It also darkens four of the preset's colours in light mode, `--muted-foreground`, `--ring`, `--destructive` and `--sidebar-accent`, which were too faint. A test in `packages/ui` checks them all in both modes: 4.5:1 for text, 3:1 for icons, cursors and the focus ring, and cursors that differ with each kind of colour blindness.
- **Look:** [DESIGN.md](DESIGN.md) says which surfaces, sizes and components to use.
- **Never colour alone:** a symbol or text always says the same. Exact is `=` and approximate is `≈`.
- **Editor theme:** Monaco doesn't read these CSS variables. Keep one matching Shiki theme each for light and dark, and switch them together with the app.

### Layout

`EditorFrame` in `packages/app-ui` is the window of an open project. Files are on the left, the editor and the preview share the rest, and problems lie below the editor, so that the preview keeps its full height. Only while the preview is alone, they lie below that.

| Window | Files | Editor and preview |
|---|---|---|
| From 960 px | Panel | Side by side, or one of them |
| From 640 px | Slide in over the editor | Side by side, or one of them |
| Narrower | Slide in over the editor | One at a time |

- **Slots:** every slot has a fixed size and does not scroll. Its content fills it and scrolls by itself. The editor and the viewer stay mounted when panels close and when the window changes size.
- **Problems:** a closed panel keeps its header, with the number of errors and warnings. It is in view in every layout, because nothing else shows them.
- **Messages:** a message fills the preview only if there is no page to show. Otherwise it is a bar above the last good preview.
- **Preview controls:** page, zoom and the download of the PDF are in a bar above the pages, outside of what scrolls. It is as high as the file tabs and stays while there are no pages. In a narrow panel, "Fit width" is only in the zoom menu.
- **Keyboard:** F6 and Shift+F6 move between the panels, because the editor uses Tab itself. Splitters move with the arrow keys and close a panel with Enter. Delete closes a file tab.
- **Focus:** after a command from a menu, the focus goes back to the editor or to where it was, so that typing goes on. `useFocusReturn` in `menu-bar.tsx` does this.
- **Title bar:** in Electron the top bar can be the title bar. It keeps clear of the window's buttons through the `titlebar-area-*` variables of Window Controls Overlay.
- **Pages around it:** `/` is the list of projects, also for people who are not signed in. `/sign-in`, `/sign-up` and `/invite` are forms. A project on the server is at `/server/projects/<id>`, and one in the browser at `/projects/<id>`, so that a link says which of the two it means. Pages that need the server stay empty until it says who is signed in, so nobody sees a form that is not for them.
- **Text:** all text is in `packages/app-ui/src/text.ts`, as one object that a translation can replace. What only the settings and notices of the desktop app say is in `computer/text.ts` beside it, so that the web app does not load it.
- **Sample page:** `/sample.html` of the development server shows the layout and every state with made-up data. The production build does not contain it.

### Screens and what is behind them

`packages/app-ui` has the screens. They get plain values and callbacks, and do no storing, fetching or compiling. `packages/workspace` does that, for both shells:

| Part | Does |
|---|---|
| `openWorkbench` | Everything of one open project: document, files, compilers, and what the device remembers |
| `createCompileSession` | Chooses the engine, runs the live preview, and makes the final PDF with a second engine session if the live one is only approximate |
| `openFiles` | Tabs, the editor, and one undo history per text, which outlives the tab |
| `ProjectWindow` (`@unitex/workspace/window`) | Joins those to the screens |

A shell passes a storage, a list of engines and what its menus do to `ProjectWindow`. Each engine is a driver behind `lazyDriver`, so its code loads when a project first needs it. The start screen loads neither editor, engines nor viewer.

### Pages of older states

The history shows the pages of any moment. `packages/workspace/src/past` builds them and finds the changes on them.

- **One engine at a time.** An engine can take 2 GB, so `CompileSession.lend` gives its place away. The live engine ends when the first older state has to be built, and starts again when the history closes. Its last pages stay in the viewer. If the live preview has built exactly the present text, the history takes those pages and nothing ends.
- **What is built:** the state that is on the screen, then the other side of the comparison. Choosing another moment cancels everything that is not wanted any more. States follow each other in one session, as edits, so most need no new start. If one fails after another, it is built once more from the beginning, because what is left of the first can be the reason.
- **Kept** are up to 8 finished states and 64 MB, besides those on the screen. Closing the history frees them.
- **If a state does not build,** up to five other moments are tried, the nearest first. The person can stop that.
- **On disk** a computer's compiler gets a folder of its own for older states, `past/<random ID>` in the project's build folder, with its own caches. It goes when the session ends. What a crash left goes at the next start. From the live build's output it gets only a copy of the index of fonts, if the person has none: regular files, no links, and nothing that a running or stopped build may have left half written. Shell escape is on only if it is on for the project now.
- **Missing pictures** are waited for only while a download runs, for at most 20 seconds and once for each file. A state that lacks one is built again when the file has arrived, or when there is a connection again.
- **Finding a change on the pages:** for LaTeX the engine says where a line is, and each answer has to lead back to that line. Then the words of the line narrow it down. Neither typst.ts nor Typst's own program tells where something is from, so there the words of the source are matched with those on the pages, in rows that occur only once. What is not found gets no mark, and neither do comments and labels.

## Desktop shell

`apps/desktop` is Electron. Its page has the same screens as the web app, from the same packages. It has a main process, a page, and a preload script between them.

- **Origin:** the page is at `app://unitex`, a scheme of our own. IndexedDB and `localStorage` belong to that address, so it must never change, or people lose their projects. Links that open the app from elsewhere need another scheme.
- **Files:** the main process lists the files of the build when it starts, and serves only those. It sends the page's policy, and the narrower ones for the scripts of Typst and Tinymist, as the server does.
- **Network:** the page cannot reach one. Its policy stops requests, but not WebRTC. So its session also has a proxy that cannot exist, and WebRTC may not go around that. Requests to [servers](#servers-of-the-desktop-app) come from the main process, so they need no exception. Downloads there have a session of their own, `downloads`. Chromium itself would download a dictionary for the spell checker of each session, so none has a language.
- **Typst packages** and the Chinese, Japanese and Korean font need a download in the main process, which does not exist yet. The one of TexLab shows how.
- **Page code** runs in Chromium's sandbox, without Node, and gets only the functions in `preload.ts`. The app never leaves its page, opens no second window and allows only two permissions: writing to the clipboard and keeping storage when the disk is nearly full.
- **Links** come from other people's documents. Before an `http:` or `https:` link opens in the browser, the main process asks in a dialog of the system, once for each origin. It shows the address that opens, with other alphabets in host names as `xn--` and without the middle if it is long. A yes is kept in `sites.json` in the app's data folder, where the page cannot reach it. `mailto:` opens without asking, with only the people, the subject and the text. Nothing else opens, and neither do links with a user name or more than 2,000 characters. One link is handled at a time, and others are dropped meanwhile.
- **What is left for a script in the page:** it can read and change the projects stored there. It can send data out in the address of a link, to a site that the person allowed, now or before, and as a project to a server that the person added. It can also fill in a mail, which the person would have to send, replace what is in the clipboard, and open the system's dialog for saving a file. It can have TexLab downloaded, and ask it about any text.
- **Links that do not open** are named in a bar, with the reason. The settings on this computer list the sites that open without asking, and can forget each.
- **What the main process keeps** in the app's data: `choices.json` with the folder and the approval of shell escape for each project and account, `servers.json`, `sites.json`, `texyon.json`, the descriptions in `compilers`, and the builds. None of it is synced, and the page reaches it only through requests.
- **What a script in the page can do with that:** it can build with a compiler from the list, with programs if the person approved shell escape for that project. It can also read and replace files in the folder that the person picked, also those that were there before, if it guesses their names. That is what the page does for the person. A folder inside the app's own data cannot be picked, because a file there could describe a compiler. It cannot approve anything, name a folder, or name a program.
- **Closing:** the page stores the last edits when its window closes, the app quits or the system stops it. If they could not be stored, the app asks before it closes. If the page's process crashes, the edits of the last fraction of a second can be lost, and the app offers to reload or quit.
- **Window:** Electron remembers its size and place, except the place on Wayland, which does not tell. The window appears once the page is drawn, so it does not flash. The system's buttons lie over the top bar.
- **Shortcuts:** the menu leaves out Ctrl+M and Ctrl+W, which people use in the editor.

### Local projects

The main process takes Electron's single-instance lock before it starts one storage worker. A second launch brings the existing window to the front. The worker owns `projects.sqlite` in Electron's `userData` folder. It uses the `node:sqlite` that ships with Electron, so the adapter lives in the desktop app. The sandboxed page gets a `ProjectStorage` through the bridge. It sends IDs and bytes, never paths or SQL. Binary messages carry at most 1 MiB each, with a limit of 512 MiB per transfer. Only the final request can commit a write.

SQLite's write-ahead log lets an edit commit by appending to the log and lets SQLite recover committed edits after a crash. With `synchronous=FULL` SQLite syncs the log before confirming each commit, including when power might fail before the next checkpoint. We also request `fullfsync` on systems that support it. Keep the database and its WAL together. The worker checks `user_version` before opening for writes and refuses a newer or damaged store. It never falls back to an empty one.

The page cannot wait for answers once its window closes. So it hands over a whole edit at once, however large, and an edit does not wait for a file that is being stored. Files and compacted states go one part after another, which keeps little of them in memory. Before the app ends, the worker stores what it was given and closes the database.

If the database cannot be read, the projects page says why, whether anything is lost and what to do, and shows no list. `newer` asks for an update of the app. `damaged` can show the file in its folder, or rename it and start without projects after a dialog of the system. The file is never deleted. The records of [project folders](#project-folder-on-desktop) are a database of their own, which a bar in the project offers to replace in the same way. The app then no longer knows which files in the folders are its own. It takes those that are equal to the project's, and asks about each that differs. In an open project, a full disk or an edit that is too large shows the bar that offers a download.

### Servers of the desktop app

The app needs none. Someone who uses servers adds each by its address, and signs in there as in the web app.

- **All requests come from the main process,** in `src/main/server-net.ts`. The page keeps its policy, which allows no network at all. It says which server, by ID, and which request of our API, which has to be in `packages/server-api/src/routes.ts`. The main process knows the address. If the page asked by itself, its policy would need every server's address, and each server would have to accept requests from another origin, with cookies.
- **Adding one** asks in a dialog of the system whether the person trusts the server, before anything is sent. The address needs `https:`, except for this computer itself: `localhost`, `127.0.0.1` and `[::1]`. The app then asks for `/api/version`, without cookies. It remembers the server in `servers.json` under a random ID that it makes itself, at most 20.
- **Sessions:** each server has an Electron session of its own, `persist:server-<id>`. Cookies are bound to a host but not to a port, so one session for all would mix two servers on one machine. The page never sees a cookie. Removing a server deletes its session.
- **To the server** the app looks like its own web page, with the server's address as `Origin`. So its checks stay as strict as they are for browsers.
- **Other addresses** are asked only for the files of projects, which a server can keep elsewhere. It says where with a redirect, or with a link for an upload. Whoever adds a server trusts it to choose that address, also one in their own network. The link needs `https:`, unless the server itself runs on this computer without it. It gets no cookies and leads no further. Any other request that is redirected fails, and the app says that the server moved. It does not go on after a certificate error either, or offer to. Client certificates are not supported.
- **Limits:** a request ends after a minute of silence, and after two minutes in all plus the time that a slow line needs for what it sends and for the longest answer that it may get. Only a file may have 50 MiB, any other answer 16 MiB.
- **WebSockets** run in the main process too, at most 32. The page has a class that looks like the browser's, for Hocuspocus.
- **Cookies on the disk** are in the app's data, in a folder that only this person can open. The `EnableCookieEncryption` fuse, which installers turn on, encrypts them with a key from the keychain of the system. On Linux without a keyring, Chromium uses a key that everyone knows, and only the permissions of the folder protect them. The same holds in development, without the fuse.

**The browser signs in** with a server's provider, as [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) recommends. People see the provider's address there, have their passwords, and are often signed in already. The provider sends the browser back to the server, whose callback sees in the `state` that the sign-in belongs to an app, and at which port of `127.0.0.1`. It passes the answer on to there without using it. The app listens at that port only until then, and at most 10 minutes. It hands the answer to the server with the cookies that it began with, so nobody else's answer signs it in. `app-sign-in.ts` in `packages/server-api` has both ends.

**A server is trusted only with its own projects.** It chooses its projects' IDs, which can be those of a local project or of another server. So every key has the server in it: `<server>.<project>` in the main process, for the folder, the approval of shell escape, builds and TexLab, and the server's origin in the page's databases, locks and channels. An approval for one says nothing about the other. What a server sends reaches the main process only as answers to requests, which are limited in size and passed on to the page unread. There are two exceptions: the project's name, for the dialog about shell escape, which the main process asks the server for, and who is signed in.

**The folder and the approval belong to an account,** because two people can use a server on the same computer. The main process learns from the server's own answers who is signed in, and never from the page. It keeps that in `servers.json`, so it also holds without a connection. When a session ends, both wait for that person to sign in again, and nobody else gets them. The page can then only finish writing to a folder that it had open. The folder closes when the page goes away, and before anyone signs in. Signing out deletes them. While nobody is known to be signed in, documents run no programs.

**Without a connection** the list still has each server's projects, and those that were open on this computer open. A server that cannot be reached, has a wrong certificate, moved, or speaks no common version says so in its row. The others go on. Removing a server deletes everything of it from this computer except the folders that people picked, and first names projects with unsent changes. If the app ends meanwhile, the next start deletes what is left of folders and approvals. Nothing else deletes a server's copies: if `servers.json` cannot be read, the list is empty, and the copies are there again once the person adds the server and signs in. A copy that opens without a connection can be older than the server's text, and then so is the folder until the connection is back.

### Messages

The page and the main process talk through the messages in `src/messages.ts`, each with a zod schema. There are requests, which get an answer, and events from the main process. Whoever receives a message checks it. Electron sends all of the buffer behind an array of bytes, even if the array shows only a part, so the limits for requests to servers count the buffer. The main process answers only the main frame of our own page. If something fails, the page learns that it did, and the log says why.

A script that got into the page can send every message too. So a request says what the person wants, such as "open this project", and never gives a power, such as "write this file". The main process decides about paths and programs. It names projects, servers and compilers by ID. Folders, approvals and new servers come only from its own dialogs, so a script can ask for one but not answer.

To add one, declare it in `messages.ts`. The compiler then asks for a line in `preload.ts` and for the answer in `main/main.ts`. A compiler session is one request that carries the calls and one event that carries what comes back, both with the ids they have already. Electron keeps the order, and moves binary data at about 600 MB a second in both directions: 3 ms for 1 MB, 17 ms for 10 MB.

### Installers

These settings were tried in a packaged app on Linux with the sandbox on. The installers should have them:

- Package only `dist` and `package.json`, in an asar. Everything is bundled, so there are no `node_modules`.
- **Fuses off:** `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` and `GrantFileProtocolExtraPrivileges`. Without `RunAsNode`, `child_process.fork` does not work. Use `utilityProcess` for our own Node code.
- **Fuses on:** `EnableCookieEncryption`, `EnableEmbeddedAsarIntegrityValidation` and `OnlyLoadAppFromAsar`.
- Playwright cannot start an app with these fuses. A test can use `--remote-debugging-port` and Chromium's protocol.
- On Linux, the sandbox needs user namespaces, or `chrome-sandbox` owned by root with mode 4755. Ubuntu 24.04 and later need an AppArmor profile for the first.

## Editor setup

We use Microsoft's `monaco-editor` with Shiki for highlighting. It replaced `modern-monaco`, our first choice, because that package needs two workarounds in Vite and fetches its files from a public CDN if one of them breaks. [S1](spikes/S1-modern-monaco.md) compares the two.

Everything is bundled and served by us, because desktop must work offline and self-hosted servers should not depend on a public CDN.

- **Editor code and worker:** Vite bundles both. `MonacoEnvironment.getWorker` returns our own worker. The code loads when `createEditor` or `createDiffView` is first called.
- **Monaco's features:** `features.ts` imports the ones we use. This saves about 150 of 1,030 kB (gzip), and keeps commands that cannot work here, such as "Go to Definition", out of the command palette.
- **One editor, many files:** a project has one editor. Each open file has its own model, with a `unitex:` URI and its caret and scroll position. These move with the text when others edit the file while it is hidden. Closing the file frees the model. Dragging selected text is off, because Monaco moves the wrong characters if someone else edits the text above meanwhile.
- **Shared text:** `packages/editor` doesn't know Yjs. The caller passes a `bind` function, which gets each new model and returns what to do when the editor shows it and when the file closes. After that, only the binding changes the text.
- **Highlighting:** Shiki through `@shikijs/monaco`, with grammars from `tm-grammars` 1.32.22 or later. Older versions have a broken Typst grammar. We wrap the token states of `@shikijs/monaco` 4.8.2. Two of them never compare as equal, so each key press would colour the rest of the file again.
- **Grammars:** each one is its own chunk, loaded together with the languages it embeds when a file first needs it. A script makes the list and checks licences. Languages we leave out show as plain text, and so does a file whose grammar fails to load.
- **Language rules:** we write the bracket and comment rules for LaTeX, Typst and BibTeX, because neither library has them.
- **Themes:** `themes.ts` has one light and one dark theme in the app's greys. A test compares them with `globals.css` and checks the contrast of every text colour. The editor follows the `dark` class of the page.
- **Font:** Geist Mono, served by us. Latin text needs 23 kB, and italics 26 kB more.
- **Isolation:** only `packages/editor` imports `monaco-editor`. Tests in `packages/monaco-yjs` may too.
- **Security policy:** the editor works under the policy below, which is `pagePolicy` in `@unitex/workspace/policy`. The development servers and the end-to-end tests send it too. `connect-src 'self'` is there for the [preview viewer](#preview-viewer). `pagePolicyWith` adds other sites, which the web app needs for packages and files. Vite must not put fonts into the CSS as `data:` URLs, so each app sets `assetsInlineLimit`.

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

Checked on 24 December 2026 with all outside requests blocked, in a production build in Chromium and in a packaged Electron 45 app on Linux with the sandbox on: two editors on one page, the worker, the diff view, both languages, theme switching and typing. The end-to-end tests repeat this for the web app. S1 has the earlier check in Firefox.

## Preview viewer

`packages/preview` shows all five kinds of output. One class places the pages, scrolls, zooms and handles clicks. A small `Source` for each kind applies previews and draws pages.

| Kind | Drawn by | Isolation |
|---|---|---|
| SVG | The browser, as the source of an `<img>` | In an `<img>`, browsers run no scripts and load nothing. Styles and ids stay inside. |
| Bitmap | The engine, through `drawPages` | Pixels only |
| Drawn pages | The viewer, from TeX's glyphs, lines, images and drawings, on a canvas | It checks every list before use. Text gets into the page only as text, and numbers only as numbers. |
| Typst vector | typst.ts, in a worker of its own | A panic ends the worker. A new one starts with a full preview. |
| PDF | PDF.js, without its annotation, form and scripting parts | Fonts, character maps and decoders come from our own server. |

- **Using it:** `createPreview` makes a controller, and `PreviewPages`, `PreviewControls` and `PreviewNotice` show it. The controller takes every preview in order and owns its data from then on. It calls `onNeedFull` when only a full preview can help. After three failures within 30 seconds it stops and offers to try again.
- **Steady scroll:** the page that fills most of the view stays where it is when pages above it change. Page numbers don't identify a page, because an added page changes them all. So the viewer compares contents to find where the page went: text for Typst, PDF and drawn pages, markup for SVG, and a small copy of the image for bitmaps.
- **No flicker:** old pixels stay until the new ones are ready, also when a page has moved.
- **Memory:** only pages within one screen of the view have a drawing. One drawing has at most 16 million pixels and all of them 64 million (256 MB). Beyond that, Typst, PDF and drawn pages get a second drawing of the part in view. Bitmap pages get softer, because `drawPages` only draws whole pages.
- **Links** lie over the page as our own elements. Only `http`, `https` and `mailto` addresses reach the app, through a callback.
- **Limits:** only PDFs and drawn pages have text to select. The browser's own search finds text only on pages near the view, and we have none of our own yet. SVG figures in Typst documents are drawn as images of at most 2,048 pixels a side.

- **Places and marks:** `position`, `scrollTo` and `reveal` are for whoever scrolls it together with something else, and `onScroll` tells only what the reader does. `setMarks` puts marks over the pages, and a click on one goes to `onMarkClick`. `texts` has the words on the pages with their boxes, for PDF, drawn and Typst pages.

Drawn pages are for the engine that replaces Texyon. [RTEX_MIGRATION.md](RTEX_MIGRATION.md#pages) has their format, how they are drawn, and what the engine's driver sends.

### Drawings in display lists

Lists of our own TeX engine also have images and drawings such as TikZ pictures, so these pages need no PDF. [N5](spikes/N5-drawings.md) has the measurements.

- **In the list:** the PDF operators as the document has them, what each name in them stands for, and saved boxes in place, up to 12 in each other. An image is its file and page. Nothing refers to another page or to an object of the PDF, so a list means the same in every run. [format.ts](../packages/compiler-api/src/display-list/format.ts) describes the records.
- **Reading:** `readDisplayList` turns a known part of PDF into plain values: paths, clips, styles, transformations, gradients, masks and groups. The viewer never sees an operator. Each thing that the reader does not know becomes an item `unknown`, and `isDrawable` then says no. So a page is either drawn completely or comes from the PDF.
- **From the PDF:** patterns, text that a document writes with its own operators, gradients with PostScript functions or meshes, optional content, knockout groups, blend modes in groups that are not isolated, saved boxes that leave a colour open, and those that the PDF shows in another way than when they were saved.
- **Limits:** [budget.ts](../packages/compiler-api/src/display-list/budget.ts) estimates how long a drawing takes, by its items, the length of its lines and the area that it covers. A list beyond that is refused, and its page comes from the PDF. A plot with 50,000 points is within the limits.
- **Drawing:** masks and groups get a canvas of their own, no larger than what the clips leave, and give it back at once.

The Typst renderer works under the policy above without `'unsafe-eval'`. Checked on 24 December 2026 in Chromium only.

## Monaco binding

`monaco-yjs` keeps a Monaco model identical to a `Y.Text`, except while remote edits are held during IME input.

```ts
const binding = new MonacoBinding({
  text, model,
  awareness, undoManager, onMismatch, onTextDeleted, // all optional
});
const detach = binding.attach(editor);
binding.dispose();
```

| Area | Decision |
|---|---|
| Undo | Replace the model's public `undo`, `redo`, `canUndo` and `canRedo` methods with Yjs's `UndoManager`. Monaco's undo command calls these on the model. Users undo only their own edits. Several bindings of one text can share the manager. |
| Undo steps | Monaco calls `pushStackElement` where a step ends. The binding ends the Yjs step there too, except during IME input, which is always exactly one step. An edit by someone else ends no step. It makes Monaco forget which key came last, so the binding puts that back, through a method outside Monaco's public types. Steps are then the same as when the user types alone, in every attached editor. |
| Local edits | Replay changes in the order Monaco lists them. Sorting by offset, as `y-monaco` does, is wrong when one event merges several rounds of edits. For a replacement, insert the new text before deleting the old. Otherwise undo can put the old text back on the wrong side of what others typed next to it. |
| Large edits | Monaco reports 1,000 edits or more, such as Replace All, as one replacement of everything between them. The binding compares the two texts and sends only what changed: line by line if the number of lines is the same, otherwise by looking for the next place where both agree. Without that, the carets of the others jump and what they type ends up elsewhere. The same goes for `setValue`. |
| Remote edits | Apply each update as one batch, then correct the caret. Monaco otherwise pushes a caret along when text is inserted exactly at it. |
| IME input | While the user composes, hold remote edits back from the model and send local edits out at once, shifted past the held ones. Applied at once, remote edits damage the text for everyone. [S3](spikes/S3-ime.md) has the exact rules. |
| Carets | Shared through awareness as Yjs relative positions. While edits are held, convert local and remote caret positions too. A name shows for 2 seconds after its owner typed or moved, or while the pointer is on the caret. |
| Line endings | Always LF. Convert on import and repair carriage returns that arrive later. Every client with the file open does this. For a carriage return on its own each adds a line break, and then all but one of those are deleted again. A repair marks its line breaks, so that it never deletes what someone typed there. If the server refuses a viewer's repairs, that viewer can keep a line break that everyone else has deleted. |
| Emoji and objects | Yjs turns an emoji that is split into two U+FFFD without reporting it, so the binding does the same in the model. Formatting half an emoji splits it too, and so does text or an object in the middle that is deleted before the editor gets it. So the binding compares the texts whenever something arrived that the editor will not see. Embedded objects are deleted. Formatting is otherwise ignored. |
| Remote names and colours | Untrusted. Validate them so they cannot inject CSS or load URLs. `@unitex/monaco-yjs/awareness` has the check, also for the server. A name with nothing to see in it becomes a question mark, so nobody is there unnoticed. At most 50 people are drawn in a file, those who came first. |
| Safety net | If the model plus the held edits differs in length from the shared text, the shared text wins. `onMismatch` reports it, because it is always a bug. |
| Deleted files | The model keeps its text, `onTextDeleted` tells the app, and nothing is shared any more. |
| Dependencies | No import of Monaco, so a new Monaco version rarely needs a change here. |

Tests run in a real browser: random concurrent edits and undo across several clients, a writer without the binding, mixed line endings, and text input through an IME during remote edits, in both of Monaco's input modes (EditContext and textarea).

## Language features

We connect language servers through Monaco's own completion, hover and diagnostics APIs.

A package that knows a language implements `LanguageService` from `packages/editor`, and the app passes it to `createEditor`. So those packages do not depend on Monaco, and the editor does not know which language server is behind them.

- **Typst:** Tinymist, in both apps our build of its WASM package. The version must have the same Typst version as our typst.ts. See [below](#tinymist).
- **LaTeX on desktop:** what the browser has, and more names from [TexLab](#texlab-on-desktop) if the computer has it.
- **LaTeX everywhere:** `packages/language-latex`, from three sources:
  - **Our own lists** of commands, environments, packages and BibTeX fields, written by us. They work before the first build and without Texyon.
  - **An index of the project:** labels, sources, files, and the commands and environments it defines. It reads a file again only when someone asks for a completion or pauses, and then only the part around the change. It ignores comments and verbatim text, and half-typed text hides nothing that follows.
  - **Texyon's command list,** which the app asks for after a build with other packages than before. It has thousands of names without a description, so they come last, and the insides of packages are left out.

A completion changes only the text at the caret, never another place, because someone else may have moved that in the meantime. When someone else edits the line behind the caret or adds one above, Monaco closes the list, so an item never replaces text that has moved.

`packages/workspace/src/language-services.ts` connects both to a project. It loads them with the editor, reads LaTeX files ahead, and passes on the engine's commands. It starts Tinymist only when the project is Typst's and its first page is there, because nothing may delay that. If one of them fails to load, the editor goes on without it.

### Formatting

Shift+Alt+F, the editor's menu, its command palette and "Format file" in the File menu put the white space of the open file in order. Nothing is formatted by itself, and there are no settings. `LanguageService.format` takes a text and returns the whole new one.

- **LaTeX and BibTeX:** [tex-fmt](https://github.com/WGUNDERWOOD/tex-fmt), 380 kB of WebAssembly (Brotli), in the page. It loads with the first use, and takes 20 ms for a text of 1 MB. It indents, and removes needless spaces and empty lines. Lines are not wrapped, because the editor does that, and a paragraph that is broken anew is a conflict for everyone who writes in it. The npm package is not by the author of tex-fmt. It is built from the release tag by a workflow on GitHub, which npm attests. `tex-fmt.ts` loads the files behind its entry, because that waits for the WebAssembly at the top level, and then the bundler makes the start page load the engines.
- **Typst:** typstyle, which Tinymist contains. So formatting starts Tinymist if it does not run yet, also in a project that LaTeX builds. It formats no text that has a syntax error, and the editor says so. If Tinymist was given up, formatting tries to start it again.
- **The LaTeX document stays the same.** `format.ts` in `packages/language-latex` puts a word in the place of each `verbatim`, `lstlisting` and the like, because tex-fmt changes tabs and empty lines there. `code-environments.ts` knows them, and those that the project defines, for example with `\lstnewenvironment`. Afterwards `format.ts` takes back each line break where there was no white space, because LaTeX would print it as a space, and refuses a result that differs in more than white space. One limit: text behind `\obeyspaces` or `\obeylines` outside of such an environment is indented like any other.
- **Slow lines:** the time of tex-fmt grows with the square of a line that is full of environments. Such lines, which only programs write, stay as they are.
- **Not formatted:** `.dtx` and `.ins` files, whose code is in comments.
- **Editing together:** the editor changes only what differs, as one step to undo, so carets and what others type stay in place. If the text changes while the formatter works, it formats the new one, up to five times. It waits for an input method to finish, which would replace the wrong characters otherwise.

Monaco's own command is not used. It gives up without a word when someone else types or the caret moves, and replaces texts of more than 100,000 characters as a whole.

### Tinymist

`packages/language-typst` runs it in a worker of its own, 32 MB of WebAssembly. Its bindings take and return the messages of the Language Server Protocol, so only `worker-client.ts`, `tinymist-worker.ts` and `engine.ts` know about the browser.

The desktop app uses the same. We compared it with the native Tinymist 0.15.14, which has the same Typst version, on Linux:

| | WebAssembly | Native |
|---|---|---|
| Completion after a change, 1 kB of text | 1.9 ms | 1.6 ms |
| Completion after a change, 49 kB of text | 3.1 ms | 3.7 ms |
| Memory with that text | 36 MB | 83 MB |
| More to install or download | nothing | 33 MB, 78 MB unpacked |

A native one would also read the disk itself, and its released programs contain the two parts that we remove, so we would have to build it for six platforms. The worker already keeps a crash away from the editor. Look at this again if projects get slow, or for something that only the native one can do.

- **Files:** it has every text of the project open. Changes are sent as one small edit, before a question or when someone stops typing, because it builds the document after each. Files use `untitled:` URIs, because it does not decode `file:` ones in a browser. It says which binary files it needs. Pictures are sent empty.
- **A main file of our own:** it has no fonts, and formulas without any stop the build, which labels and citations come from. So it builds a hidden file that includes the main file and hides formulas and pictures.
- **Packages** come from Typst's registry in the web app, with the code of `compiler-typst`. They arrive after the first question about them. The desktop app has none yet, because its page cannot reach a network.
- **What we add:** paths of files and names of fonts, because its browser build lists neither. We cannot complete the names of packages, because we have no index of the registry.
- **Documentation** is Markdown from packages and other people's files. HTML, pictures and links other than to websites are removed, and Monaco does not trust the rest.
- **When it fails:** a crash, a failed download or 20 seconds without an answer restart it once. After that the editor goes on without it.

**Our build.** `tooling/tinymist/build.ts` takes a pinned commit of Tinymist, removes what the table under [Licensing](#licensing) names, and builds the web package with a pinned toolchain and Tinymist's lockfile. The package, 11.5 MB, lies next to the script, and `tinymist-web` in the catalog of the root `package.json` points to it. After an update, replace it, change the name in the catalog, and run `bun install`, which writes the new checksum to the lockfile.

### TexLab on desktop

`packages/language-latex` asks TexLab, if there is one, along with its own sources. Our own items win over TexLab's with the same name. Labels, sources, files and the commands of the project come only from us. If TexLab takes longer than 50 ms, the list appears without it, and the next key press asks again. Until that late answer is there, no list waits for TexLab, because the editor drops a list if someone types on before it is there. The text on hover comes from it only where we have none.

`apps/desktop/src/main/texlab.ts` runs it, with `LanguageServer` from `@unitex/compiler-node/language-server`.

- **It sees one text at a time, and no files.** Each question brings its text as the document `untitled:main.tex`. That has no folder, and TexLab then looks for nothing.
- **Packages of the project:** it offers only commands of packages that the text loads. So the text gets one line in front, which loads the packages of the whole project. Positions are moved by that line.
- **Programs:** its `PATH` has only a folder that does not exist. Building, chktex, formatting and the search for a TeX distribution are off in its settings, and we never send the requests for them.
- **Versions** 5.21 up to, but not including, 6. Older ones do not work with such an address. Before you take a newer one, read what it does without a folder, and run the tests with `UNITEX_TEXLAB=<program>`.
- **Which one:** the one that the app downloaded, or else one in the folders of `PATH`. Never one in a folder that a project is written to. A downloaded one is used from the next question on, and one installed by other means once the project is opened again.
- **Messages:** only the methods in `language-server.ts` are sent. Every request from the server is refused, and its other messages are ignored. A message has at most 32 MiB and an answer 10 seconds.
- **When it fails:** it starts again after 1, 5 and 30 seconds, and then stays off until the project is opened again. The editor does not wait for it and shows no message.
- **When it ends:** with the project, the page or the app, with everything that it started. It has the same guard process as a build.
- **Download:** `texlab-download.ts` has the version, and the size and checksum for each platform. It fetches the official release from GitHub over HTTPS, in a session of its own, and only when the page asks. The settings on this computer say what TexLab is, its licence, its size and where it comes from, next to the button. The download goes on when they are closed, and can be cancelled there. Nothing is written before the checksum is right. The program is at `texlab/<version>/` in the app's data folder.

Its warnings, "Go to Definition" and [formatting](#formatting) are not used. Only Linux was tried. The archives for the other platforms were downloaded and unpacked, but not started.

## Self-hosting

The default install is a Docker Compose file with two containers: our server and Postgres. Files go on local disk. Typst and Texyon run in the browser, so this is enough for editing, collaboration and preview.

- **Compile worker:** an optional third container for LaTeX and Typst CLI builds.
- **Sign-in:** email and password, plus Google and a configurable OpenID Connect provider.
- **HTTPS:** needed except on localhost, because browsers offer the hashing we use for files and the service worker only there.
- **Packages and fonts:** the app contains the text and maths fonts that Typst needs, 17 files of 9.6 MB. They are those of the Typst 0.15.1 command line, except New Computer Modern Regular, which is an older version because the newer one is under the GPL. Fonts for Chinese, Japanese and Korean are extra. A project can bring its own fonts: the browser finds every `.ttf`, `.otf`, `.ttc` and `.otc` file in it, and the Typst command line does the same with `--font-path` set to the project's folder. Browsers get Texyon's files, Typst's packages and the extra font from their original sites.
- **No required cloud services.**

The engines in the browser get these files themselves, so they cost the server nothing:

| Address | Has |
|---|---|
| `https://packages.typst.org/preview/<name>-<version>.tar.gz` | Typst's packages |
| `https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@<commit>/…/NotoSansCJKsc-Regular.otf` | One font for Chinese, Japanese and Korean. The browser checks its hash. |
| `https://bundles.texyon.org/texlive2026.ttb` | Texyon's file with all of TeX Live, 1.9 GB. The engine asks for parts of it. |
| `/api/v1/texlive/<hash>` on our server | The files of TeX Live for realtime-tex and unitex TeX, and the LaTeX format of unitex TeX, if the server has them. Vite takes them from the folder in `UNITEX_TEXLIVE_FOLDER`. See [SELF_HOSTING.md](SELF_HOSTING.md#optional-tex-live-files-for-lualatex). |

The first three addresses are in the `/policy` of `compiler-typst` and `compiler-texyon`. The policies of the page and of Texyon's worker allow just these, and the drivers refuse any other site. All three sites allow requests from any origin, and tell browsers to keep the files for 90 days or longer. They see the IP address of whoever builds a document, which package it needs, and the address of the server in the `Origin` header, but no cookie. If one is down, documents that need something new from it do not build.

`/api/v1/texlive/` only passes on the files of a folder. Otherwise it redirects to the bucket or the web address, which the policy of the engine's worker then allows too. A web address is asked for again after an hour. The link into a bucket stays the same for three days, because the engines ask for the same files again and count on the browser's cache. They check each file's hash themselves.

Nobody needs to sign in for these files, because projects in the browser work without an account. If the server sends TeX Live's files from a folder, it limits each client instead, which is an IPv4 address or a /64 of IPv6:

| Limit | For each client | For all |
|---|---|---|
| Requests whose file is being opened | 3 | |
| Answers being sent, with those above | 16 | 128 |
| Further requests that wait their turn | 400, then status 429 | |

The driver of realtime-tex asks for five files at once ahead of time, and its two workers for one each. So 40 people can open a project at the same moment before anyone is refused. A missing file keeps its place for a second, against guessing names. A connection that takes less than 64 KiB in a minute is closed, and so is any answer after 15 minutes. When all 128 places are taken, clients take turns. How much someone downloads in a day is not limited, nor how many addresses they use, such as many /64 of one provider. Whoever runs a server can limit both in the reverse proxy.

A local desktop project has no server in between, so it downloads missing packages directly from Texyon's site or Typst's package registry. The app asks first and offers Texyon's full download for offline use.

### Settings

The server reads these environment variables. It does not start if one is wrong, and says which.

| Variable | Default | Meaning |
|---|---|---|
| `UNITEX_URL` | required | The address in the browser, such as `https://unitex.example`. HTTPS except on localhost. |
| `UNITEX_SECRET` | required | At least 32 random characters, which sign the cookies |
| `DATABASE_URL` | required | `postgres://…` |
| `UNITEX_HOST`, `UNITEX_PORT` | `127.0.0.1`, `3000` | Where it listens. A container needs `0.0.0.0`. |
| `UNITEX_WEB_FOLDER` | `apps/web/dist` | The build of the web app |
| `UNITEX_DATA_FOLDER` | `apps/server/data` | Uploaded files in `files/`. The server has to be able to write here. |
| `UNITEX_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | none | Keeps uploaded files in S3 instead. All four or none. The key needs the rights to read, write and delete objects and to list the bucket. The apps exchange files with it themselves, so it needs a [CORS policy](SELF_HOSTING.md#files-straight-to-and-from-the-bucket). |
| `UNITEX_S3_REGION`, `UNITEX_S3_PREFIX` | `us-east-1`, none | The prefix is a folder in the bucket. |
| `UNITEX_S3_ADDRESSING` | `path` | `host` puts the bucket's name into the host name. |
| `UNITEX_SIGN_UP` | `invitation` | Who can create an account: people with an invitation, also everyone from `UNITEX_OIDC_ISSUER` (`oidc`), or everyone (`open`). With `invitation`, any member can still bring in people, by inviting them to a project of their own, and the administrator can invite people without a project. |
| `UNITEX_TRUSTED_PROXIES` | `0` | How many reverse proxies in front add to `X-Forwarded-For`. Too few, and all people share one rate limit. With `0`, the log warns once if a request has that header. Too many, and anyone can evade it. |
| `UNITEX_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_NAME` | none | A sign-in provider. It has to allow `<UNITEX_URL>/api/v1/auth/callback/oidc`. If it is down, the server still runs and passwords still work. |
| `UNITEX_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET` | none | Set both to offer Google. Register `<UNITEX_URL>/api/v1/auth/callback/google` for both apps. |

It updates its tables when it starts. It also stores, lists and deletes a small file, and stops if that fails. With buckets, it follows its own links and checks that browsers may, too. If only the host of TeX Live is down, it warns and goes on.

Once a day it deletes uploaded files that no project has and that are over a day old, also those of deleted projects. An upload stores its file first. Then, in one short transaction with a lock on the hash, it checks that the file is still there and records it. If the clean-up was faster, it stores the file again. The clean-up checks and deletes under the same lock.

The server uses up to 20 connections to Postgres. `DATABASE_URL` must not go through a pooler that shares connections between transactions, such as PgBouncer in transaction mode, because the lock for updating the tables belongs to a connection.

A connection can break without a word, for example when a firewall forgets it. The system notices only after about 15 minutes. So `database.ts` closes the connection if a query or a transaction takes 10 seconds, and Postgres ends a transaction that hears nothing for as long, or it would keep its locks. A transaction that also waits for the storage of files gets 3 minutes with `patiently`. Updating the tables has no limit.

`GET /api/health` checks that Postgres answers `select 1` within 2 seconds and returns `200` or `503` without version or error details. It needs no account and reuses an in-flight check so a hung query cannot pile up connections.

In the container image, the server runs with Bun as the non-root `bun` user with a read-only root file system, `UNITEX_HOST=0.0.0.0`, `UNITEX_WEB_FOLDER=/app/web` and `UNITEX_DATA_FOLDER=/data`. `compose.yaml` binds the server port to `127.0.0.1` by default (`UNITEX_BIND_ADDRESS`) and mounts Postgres 18 at `/var/lib/postgresql`.

### Accounts and roles

- **The first account** becomes the administrator, and needs a setup code. The server prints the code when it starts without any account, and makes a new one at each start. The administrator has no access to projects of others.
- **Invitations** are links to a project. Each lets one person in, and expires after 7 days unless the owner chooses otherwise. One that never expires works until it is used or revoked. They also allow creating an account. Everyone can own a project, so every member can bring people to the server. When someone stops being an owner, their open invitations end.
- **Invitations without a project** only allow creating an account. The administrator makes them, and sees and revokes all of them.
- **Removing someone** does not end the open links, and nobody can tell which of them that person has. So the app shows them and revokes them too, unless the owner unticks it.
- **Sign-in providers** use Better Auth’s generic OAuth plugin. Both apps start with `POST /api/v1/sign-in/oidc` or `POST /api/v1/sign-in/google`. Older servers omit `google` from the sign-in options, so the apps leave out that button. Neither provider holds up startup. The Google logo ships with the app and discovery at `https://accounts.google.com` waits for a sign-in. The browser follows a link, so `form-action 'none'` stays in force.
- **The encrypted state cookie** carries the chosen provider, invitation and setup code. The provider that answers must match before an account or session is created. Only the configured `oidc` provider can waive invitations under `UNITEX_SIGN_UP=oidc`. Google needs an invitation under both `invitation` and `oidc`, and none under `open`. The setup code still comes first.
- **No mail server is needed.** Password accounts have no address check, so equal addresses never link accounts. Google must return a verified address and a signed ID token. The provider ID and subject (`sub`) identify the account even after an address change. The server discards tokens and signing out ends only the unitex session.
- **Forgotten passwords:** `bun dist/main.js reset-password <email>` in the container prints a new one and ends all sessions of the account.

| | Owner | Editor | Commenter | Viewer |
|---|---|---|---|---|
| Open the project and its files, see the members, leave | yes | yes | yes | yes |
| Comment | yes | yes | yes | |
| Change the source, add files, rename the project | yes | yes | | |
| Invite, remove and change members, delete the project | yes | | | |

`packages/server-api/src/roles.ts` is this table in code, and everything that asks for permission uses it. A project always keeps an owner. The last one cannot leave. Only owners see the mail addresses of others.

## Security

Project files come from other people, and TeX is a programming language.

- **Files are served so that they never run.** Every file is sent as a download of unknown type, with a policy that forbids everything.
- **Knowing a hash is not enough to read a file.** Projects share the storage of files. The server records which project has which file, and only uploading the content adds a record.
- **A project that someone has no access to** gives the same answer as one that does not exist.
- **Other sites cannot act for someone.** The server refuses requests that change something unless they come from its own pages. This includes opening a WebSocket, because browsers let any site do that.
- **The token of an invitation** is after the `#` of its link, so it is in no log and no referrer. The app takes it out of the address at once and keeps it only in memory. It sends it in the body of a request.
- **After signing in** people go to a project or to the list. The address of the sign-in page can only name a project by its ID, not an address, so no link can lead them to another site.
- **Offline copies are not encrypted.** The app keeps accounts apart, but someone who can use the same browser profile can read the files on its disk. Signing out deletes them.
- **What the sign-in provider answers** comes back in the address, where anyone can write. The app only looks up the code in its own texts.
- **Nobody can appear as someone else.** The server puts the account's ID and name on each caret, and a connection can move only its own.
- **A collaborator cannot break a project** by sending damaged edits, or by raising its schema version so that no app opens it. They can still delete its content, like every editor, or use up its limits, so that others have to continue in a copy. [Editing together](#editing-together) has the limits.
- **People who only read a project** do not learn from its history who wrote something, when, or what no named version has. The server leaves that out, not the app. What remains is how long the missing text was, and the IDs of files that came and went.
- **Uploads are limited** to 50 MiB, 30 minutes, 2 at once for each account and 8 for the server, because each is in memory until it is on the disk. Further ones get status 429. Eight files of 50 MiB at once brought the server from 80 MiB to about 700 MiB. With a bucket, none is in memory, and the limit is for files that the server looks for there.
- **Commands are never synced.** Custom toolchains live only on the user's machine.
- **No shell.** Commands are argument lists, and latexmk starts its tools without a shell. A version of latexmk where that does not work is refused.
- **Nothing a collaborator adds is written outside the project folder,** through links or otherwise, and files that programs run by themselves are not written at all. See [Project folder on desktop](#project-folder-on-desktop).
- **latexmk runs with `-norc`,** because a project's `.latexmkrc` is executable Perl.
- **Shell escape is off.** Each person approves it per project, on their own machine, in a dialog of the system. The same project on another server needs its own approval. After that, a document can do whatever the person can, and a program it starts can outlive the build.
- **A document can read every file that the person can read,** and put it into the PDF. TeX has no reliable setting against this, so it also holds without shell escape. Whoever then shares the PDF shares the file. Typst reads only the project folder and packages.
- **A LaTeX document can write** only to the project folder and the output folder. The person's own TeX folder is only read. This needs latexmk with our configuration.
- **Biber before 2.22 and LuaTeX before 1.17** are refused, unless shell escape is approved.
- **The server's LaTeX worker** has no internet access and no app secrets, and has time and memory limits. It never gets the Docker socket, which would effectively give it control of the host.
- **gVisor** is recommended for public instances. The host must have it installed.

## Licensing

Our code is MIT. Five components have other terms.

| Component | Licence | Handling |
|---|---|---|
| Texyon WASM engine | AGPL 3.0 or later, because it includes MuPDF. The TypeScript in the same npm package is MIT. | Optional engine, downloaded separately |
| LuaHBTeX and the core of realtime-tex as WebAssembly | GPL 3.0 or later, because of LuaTeX. The core is MIT and BSD. | A package from [a release of ours](../tooling/rtex/README.md), published with its complete source. Loaded when someone turns it on. |
| Our own TeX engine: LuaHBTeX with checkpoints as WebAssembly | GPL 3.0 or later, because of LuaTeX. The Lua code that lists what a page draws is MIT. | [A recipe](../tooling/tex-engine/README.md) of its own, which needs nothing of realtime-tex. Published in a release with its complete source. Loaded when someone chooses it. |
| TexLab | GPL 3.0 | Separate process, downloaded when the person asks for it or already installed. Never in a build. |
| Tinymist's web build | Apache-2.0, but it contains `typst-ansi-hl` (EUPL-1.2) and `ansi_colours` (LGPL-3.0-or-later) for one command that we never use | We build it without that command and those two. The licence check refuses the released one. |

Some grammars in `tm-grammars` are GPL, among them gnuplot, which LaTeX embeds. We leave them out. The script that makes our grammar list refuses them.

The About dialog shows the licence texts of everything in the build, from `third-party-notices.txt`. `tooling/notices.ts` writes that file from the packages that the build really contains, and fails if one has no licence text. The list of Rust crates in Typst's compiler and in Tinymist comes from cargo-about, through `tooling/licenses/typst-crates.ts`. Run it again when either is updated. `tex-fmt-crates.ts` beside it does the same for tex-fmt.

Rules for Texyon:

1. Only `compiler-texyon` refers to it, and no other package imports that one directly.
2. It loads on demand in its own worker and is never in the main bundle.
3. The About page links to the source of the exact version in use. If we patch it, we publish the patches.
4. The desktop build never contains it. `UNITEX_TEXYON=off bun run --filter @unitex/web build` leaves it out. The default is `on`. Other values fail.
5. CI runs `bun run licences` after the build. Then `bun run licences:off` builds just the web app with all three LaTeX engines switched off under `node_modules/.cache/without-latex` and checks it. Browser tests use the first build.

The same rules hold for `@unitex/rtex-engine`, which only `compiler-rtex` refers to and only `apps/web/src/load-rtex.ts` loads. Two parts of that package are ours and free of the engine, so others (except `compiler-tex`) may import them: `policy`, and `storage`, which clears up when the app starts. The notices link to the source of the version in use. The desktop app does not have it, and `UNITEX_RTEX=off` leaves it out of the web app. The switches are independent. All default to `on`.

The same isolation holds for the separate `@unitex/tex-engine` package (GPL), which only `compiler-tex` may refer to and only `apps/web/src/load-tex.ts` may load dynamically. `compiler-tex` and `compiler-rtex` may not import each other or refer to each other's engine. Its `policy` and `storage` are free of the engine too. The desktop app and the server do not have it, and `UNITEX_TEX=off` leaves it out of the web app.

The service worker caches each engine on use and skips them at installation. The check follows static imports, HTML links and the service worker’s initial list. For realtime-tex and unitex TeX, it requires the dynamic import of the driver, its worker and the matching WebAssembly binaries. It compares the shipped notices to the installed texts and checks the release URL and source archive name against the installed version. See [the hosting guide](SELF_HOSTING.md#licences-and-source-downloads) for the operator’s part.

The check follows installed production dependencies and reads package metadata and licence files. It accepts MIT, ISC, 0BSD, BSD-2-Clause, BSD-3-Clause, Apache-2.0, OFL-1.1, BlueOak-1.0.0, CC-BY-4.0 and CC0-1.0. One permitted alternative suffices for OR. AND requires both. Missing or unknown terms need a review in `tooling/licence-packages.ts` with the exact version, file and reason.

Vite records modules, assets and imports for the server, each shell and its workers in `dist.licences.json` beside the build. The desktop app has two builds, `dist/page` and `dist/main`, each with such a file. Neither may contain a LaTeX engine. The installer check compares the installed archive with those outputs. The image build checks the server and the web files before copying them into the runtime image. Only the web files may contain the engines. The check scans sources and output bytes for GPL, LGPL and AGPL markers. Only lazy web files from the drivers and engines of Texyon, realtime-tex and unitex TeX may contain them. The test TeX bundle and PDF.js's GPL Liberation fonts must never ship. Keep the editor, Typst font and Texyon notices with their packages. Review embedded code when updating binaries. A scan cannot identify unmarked code.

Electron itself is MIT. Its download contains `LICENSES.chromium.html`, which installers must keep, and FFmpeg as a separate library, `libffmpeg`, under the LGPL 2.1.

The desktop app can ask whether to download Texyon. It says that Texyon has another licence, but not which, because the licence check refuses its name in everything we ship. Before the download exists, the check needs a reviewed exception for that text. A no is kept, and the settings can ask again. The address is `texyonSource` in `apps/desktop/src/main/texyon.ts`. It is empty until we decide where the download comes from, and then nothing in the app mentions Texyon. The download itself is not written.

This structure is not legal advice. Whether shipping Texyon with the app puts the combination under the AGPL needs a lawyer's answer before a commercial launch or before bundling it in the desktop installer.

## Build order

1. **Core:** shadcn workspace, project format, Monaco binding, compiler API, typst.ts and Texyon in a simple web editor.
2. **Collaboration:** accounts, sync and the two-container install.
3. **Desktop:** local projects, local toolchains and sharing to a server.
4. **Server LaTeX:** the sandboxed worker. Until then, web users cannot get exact pdfLaTeX builds.
5. **Later:** comments, version history, two-way folder sync.

## Open risks

Prototype these first, because the results could change the plan:

1. **Texyon on a long, real document.** Measured in [S2](spikes/S2-texyon.md). It is fast enough in the median (26 to 43 ms), but the first edit at a new place can take seconds, and memory reaches about 1 GB. We keep it, with these rules:
   - **Release blocker:** its live pages leave out every character of a TeX virtual font, as with `times` or `mathpazo`. No web release until Texyon draws them or server builds work.
   - Its version is pinned. Before an update, run S2's tests again.
2. **IME input during remote edits.** Answered by [S3](spikes/S3-ime.md): the binding must hold remote edits. Scripted tests and a manual test with ibus-rime agree.
3. **Isolating LaTeX jobs without gVisor** on an ordinary self-hosted server. [S4](spikes/S4-latex-isolation.md) has a design that worked. It is decided before phase 4.

Also watch:

- **The desktop app** has run only on Linux, in Electron 45.8.2. macOS and Windows are untested.
- **Bibliographies and indexes.** The three browser engines share the MIT BibTeX module. The drivers of [realtime-tex](RTEX_MIGRATION.md#driver) and [unitex TeX](spikes/N3a-driver.md) run BibTeX and MakeIndex in short-lived workers between full LuaLaTeX passes. They reuse their results while the inputs agree. The page can stop either program without closing the session. Biber still needs a local or server build.
- **Texyon's worker runs documents of other people.** The page's own policy is enough for it. The server and the desktop app still send its two scripts with a narrower one, from `@unitex/compiler-texyon/policy`. It lets them read only the app's assets and the package bundle, which has to answer range requests.
- **realtime-tex and unitex TeX run documents of other people** too, as programs in Lua. See [RTEX_MIGRATION.md](RTEX_MIGRATION.md#driver) and [N3a](spikes/N3a-driver.md) for what holds them.
- **typst.ts is a release candidate.** Move to 0.8.0 when it is out. It needs `'unsafe-eval'`, which only its worker gets. The server and the desktop app send that one script with its own policy, from `@unitex/compiler-typst/policy`. The worker may then connect to nothing, and the page hands it everything. Tinymist's worker gets a policy in the same way, from `@unitex/language-typst/policy`, without `'unsafe-eval'`. Jumps between source and page are still open, because its bindings do not have them.

## References

- [shadcn/ui preset](https://ui.shadcn.com/create?preset=b27GcrRo)
- [Texyon](https://github.com/texyon-org/texyon) and [its licence notices](https://github.com/texyon-org/texyon/blob/HEAD/THIRD_PARTY_NOTICES.md)
- [LibrePaper's Texyon integration](https://github.com/LibrePaper/librepaper/pull/157)
- [typst.ts](https://github.com/Myriad-Dreamin/typst.ts), [Tinymist](https://github.com/Myriad-Dreamin/tinymist)
- [Monaco](https://github.com/microsoft/monaco-editor), [Shiki](https://github.com/shikijs/shiki), [y-monaco](https://github.com/yjs/y-monaco)
- [Yjs](https://github.com/yjs/yjs), [Hocuspocus](https://github.com/ueberdosis/hocuspocus)
- [Tauri releases](https://github.com/tauri-apps/tauri/releases)
