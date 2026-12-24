# Architecture

A realtime collaborative editor for LaTeX and Typst, with a web app and a desktop app that share one codebase.

Status: planning. Nothing is built yet. Package versions and licences were checked on 23 December 2026.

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
| Editor | `modern-monaco` 0.5.0, exact version pinned | Monaco 0.57 with Shiki highlighting and worker setup built in. Chosen over `monaco-editor` and CodeMirror 6. |
| Collaboration | Yjs 13, Hocuspocus 4 | Mature. Loro's CodeMirror and Monaco bindings are both older than a year. |
| Monaco binding | Our own | `y-monaco` was last released in July 2024 and has open bugs that affect us. |
| Typst in the browser | typst.ts | Incremental compilation in WASM. |
| LaTeX in the browser | Texyon | Keeps the document open and redraws only changed pages. |
| LaTeX on a server | latexmk with pinned TeX Live images | Exact pdfLaTeX, XeLaTeX and LuaLaTeX output. |
| API | Hono, Zod, Better Auth | |
| Data | Postgres through Drizzle | Metadata, Yjs state and the job queue. |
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
  monaco-yjs         Yjs binding for Monaco
  project-model      project format, file tree, storage interface
  compiler-api       interfaces, engine selection, scheduling
  compiler-typst     typst.ts driver
  compiler-texyon    Texyon driver (see Licensing)
  compiler-node      runs command-line compilers; used by desktop and compile-worker
  preview            page viewer for every output format
```

## Project model

Each project is one Yjs document, so every compile sees all files at one consistent point.

- **File tree:** a map from file ID to its full path and either a `Y.Text` or a content hash. Storing full paths means that moving folders at the same time cannot create a loop.
- **Images and other binary files:** stored outside Yjs under their content hash.
- **Requirement:** which language, engine and version the project needs.
- **Comments:** a separate Yjs document. Commenters can write there while the source stays read-only for them.
- **History:** periodic and named snapshots.

### Where projects live

| | Yjs data | Account |
|---|---|---|
| Local project (desktop only) | SQLite in the app's data folder | Not needed |
| Server project | Postgres, with an offline copy on each device | Needed |

The web app always needs an account, because browsers can clear local storage.

The desktop app can hold local projects next to projects from several servers. Each project records which server it belongs to. A self-hosted server may be older than the desktop app, so the two agree on an API version when connecting and show a clear message if they are incompatible.

### Project folder on desktop

The app writes ordinary files to a folder so that local compilers can read them. In the first version this is one-way.

The app remembers what it last wrote to each file. If a file has changed since then, it stops updating that file and asks whether to import the outside version or replace it. It never overwrites outside changes silently.

Paths come from collaborators, so the app rejects any path that would land outside the project folder, including through symbolic links.

### Sharing a local project

The user picks a server and signs in, and the app uploads the project. By default it uploads a fresh copy of the current text. Old versions may contain things the user deleted on purpose, so including history is a separate choice.

## Compiler API

A plain `compile(files) → pdf` would waste engines that keep a document open and update single pages, so the API is built around sessions.

```ts
interface CompilerDriver {
  id: string; // "texyon", "typst-wasm", "latexmk"
  probe(): Promise<EngineInfo>; // version and capabilities
  open(project: ProjectSnapshot, options: BuildOptions): Promise<Session>;
}

interface Session {
  update(changes: FileChange[]): void;
  compile(request: { revision: number; viewport?: PageRange }): AsyncIterable<CompileEvent>;
  export(format: "pdf"): Promise<Blob>;
  sourceToPage?(location: SourceLocation): Promise<PageLocation | null>;
  pageToSource?(location: PageLocation): Promise<SourceLocation | null>;
  cancel(): void;
  close(): Promise<void>;
}

type CompileEvent =
  | { type: "log"; text: string }
  | { type: "diagnostics"; items: Diagnostic[] }
  | { type: "preview"; revision: number; output: Preview }
  | { type: "failed"; reason: "crash" | "timeout" | "memory" | "missing"; detail: string }
  | { type: "done"; revision: number; ok: boolean };

type Preview =
  | { kind: "svg-pages" | "bitmap-pages"; changed: Page[]; pageCount: number }
  | { kind: "typst-vector"; delta: Uint8Array }
  | { kind: "pdf"; blob: Blob };
```

A **driver** knows an engine. A **host** knows where it runs. The same interface crosses three transports:

| Host | Transport | Drivers |
|---|---|---|
| Browser | Web Worker | Texyon, typst.ts |
| Desktop | Electron IPC | latexmk, Tectonic, Typst CLI, custom |
| Server | WebSocket | latexmk, Typst CLI |

Compilers read project text from Yjs, not from Monaco, because collaborators can edit files that are not open in the editor.

### Choosing an engine

The project says what it needs. Each machine decides how to provide it.

```ts
type Requirement =
  | { language: "latex"; engine: "pdflatex" | "xelatex" | "lualatex"; texlive: string; main: string }
  | { language: "typst"; version: string; main: string };
```

| Slot | Order tried |
|---|---|
| Live preview | User's override, browser, local toolchain, server |
| Final build | User's override, matching local toolchain, matching browser engine, server |

If nothing matches exactly, the app offers what is available and labels the result **approximate**. Texyon is based on XeTeX, so its preview of a pdfLaTeX or LuaLaTeX project is always approximate. The app never switches engines silently.

### Building the right version

A server build request carries the client's Yjs state vector. The server waits until it has those edits, then takes its snapshot. Users always build what they see.

Each session has at most one compile running and one waiting, and newer edits replace the waiting one. Engines that start from scratch, such as latexmk, run after a pause in typing or on demand.

### Caching

- **Finished builds:** the key covers file contents, toolchain, options and the current date, because documents can print `\today`. Collaborators share results. "Rebuild" skips the cache.
- **LaTeX auxiliary files:** kept per project and toolchain. A clean build discards them.

### Errors

| Kind | Example | Response |
|---|---|---|
| Document | Undefined command | Mark the line and keep the last good preview |
| Engine | Crash, timeout, out of memory | Restart and retry once, then offer another engine |
| Setup | Missing package, font or toolchain | Say what is missing and how to fix it |

### Custom toolchains

Any command-line compiler can be described in a manifest:

```json
{
  "id": "my-texlive",
  "language": "latex",
  "probe": ["latexmk", "-version"],
  "build": ["latexmk", "-norc", "{engineArgs}", "-synctex=1", "-file-line-error",
            "-interaction=nonstopmode", "-no-shell-escape", "-outdir={out}", "{main}"],
  "engineArgs": { "pdflatex": ["-pdf"], "xelatex": ["-pdfxe"], "lualatex": ["-pdflua"] },
  "output": "{out}/{jobname}.pdf",
  "diagnostics": "latex-log"
}
```

We ship presets for latexmk, Tectonic and the Typst CLI.

## Interface

The interface uses shadcn/ui with preset `b27GcrRo`:

| Setting | Value |
|---|---|
| Style | Rhea |
| Primitives | Base UI |
| Colours | Neutral for the base, theme and charts |
| Icons | Lucide |
| Font | Inter, for headings too |
| Radius | Default |
| Styling | Tailwind CSS 4 with CSS variables |

Create the workspace with:

```sh
pnpm dlx shadcn@4.24.1 init -t vite --monorepo -b base -p b27GcrRo -n <name>
```

This creates a new `<name>` folder. The parent folder must not contain a `package.json`, or the command fails. It produces `apps/web` and `packages/ui`, and we add the other packages to it.

- **Components:** add them with the shadcn CLI, into `packages/ui`. `app-ui` and `preview` import from there and don't define their own buttons or dialogs.
- **Tailwind sources:** the generated CSS scans only `apps` and `packages/ui`. Add `@source` lines for `app-ui`, `editor` and `preview`, or their styles will be missing.
- **Offline:** Inter is installed as a package, so no font is fetched from the internet.
- **Extra colours:** the preset is almost entirely grey. Add our own CSS variables for collaborator cursors, warnings, and the exact and approximate build labels, each checked in light and dark mode.
- **Editor theme:** Monaco doesn't read these CSS variables. Keep one matching Shiki theme each for light and dark, and switch them together with the app.

## Editor setup

`modern-monaco` loads the editor itself, its grammars and its themes from esm.sh by default. We host all of them ourselves, because desktop must work offline and self-hosted servers should not depend on a public CDN.

- **Editor code:** an import map in the page points `modern-monaco/editor-core` at our copy. The library reads the map from the page's HTML, so it must be inline, and a strict content security policy has to allow it.
- **Grammars and themes:** set the `cdn` option to our own address and serve the pinned `tm-grammars` and `tm-themes` files there. The LaTeX grammar needs about 16 embedded languages, such as Python and YAML. If any are missing, LaTeX highlighting mostly stops working.
- **Entry point:** `modern-monaco/core` with `init()`, which leaves out the built-in web-language services we don't need.
- **Workspace:** not used. It saves files to browser storage on its own, and Yjs already holds the project.
- **Isolation:** only `packages/editor` imports `modern-monaco`. Its README warns that the API may change at any time, and this keeps a move to `monaco-editor` small.

Checked on 23 December 2026 in Chromium and Firefox, with all outside requests blocked: the editor, its worker, two editors on one page, the diff view, and LaTeX and Typst highlighting all worked, and nothing was requested from outside. Not yet checked: Vite builds, which the project does not list as supported, and Electron.

## Monaco binding

`monaco-yjs` keeps a Monaco model identical to a `Y.Text`.

```ts
const binding = new MonacoBinding({ text, model, awareness, undoManager });
binding.attach(editor);
binding.dispose();
```

| Area | Decision |
|---|---|
| Undo | Replace the model's public `undo`, `redo`, `canUndo` and `canRedo` methods with Yjs's `UndoManager`. Monaco's undo command calls these on the model. Users undo only their own edits. |
| Undo steps | Monaco calls `pushStackElement` where a step ends. The binding ends the Yjs step there too. |
| Local edits | Replay changes in the order Monaco lists them. Sorting by offset, as `y-monaco` does, is wrong when one event merges several rounds of edits. |
| Remote edits | Apply each update as one batch, then correct the caret. Monaco otherwise pushes a caret along when text is inserted exactly at it. |
| Line endings | Always LF. Convert on import and repair carriage returns that arrive later. |
| Remote names and colours | Untrusted. Validate them so they cannot inject CSS or load URLs. |
| Safety net | If the model and the shared text differ in length, the shared text wins. |
| Dependencies | No runtime import of Monaco, so it works with `modern-monaco` and `monaco-editor`. |

Tests run in a real browser: random concurrent edits and undo across several clients, mixed line endings, and text input through an IME during remote edits.

## Language features

We connect language servers through Monaco's own completion, hover and diagnostics APIs. `modern-monaco` has no built-in way to reach an external language server yet.

- **Typst:** Tinymist. A local process on desktop, and a WASM build in the browser. The npm build we found dates from January 2025, so we probably need to build it ourselves.
- **LaTeX on desktop:** TexLab, as a separate process.
- **LaTeX in the browser:** completions from Texyon's command list, plus our own index of labels and citations.

## Self-hosting

The default install is a Docker Compose file with two containers: our server and Postgres. Files go on local disk. Typst and Texyon run in the browser, so this is enough for editing, collaboration and preview.

- **Compile worker:** an optional third container for LaTeX and Typst CLI builds.
- **Sign-in:** email and password, plus OIDC.
- **Texyon packages:** the server fetches and caches them, so browsers never contact Texyon's site. A full mirror is about 1.9 GB.
- **No required cloud services.**

A local desktop project has no server in between, so it downloads missing Texyon packages directly from Texyon's site. The app asks first and offers the full download for offline use.

## Security

Project files come from other people, and TeX is a programming language.

- **Commands are never synced.** Custom toolchains live only on the user's machine.
- **No shell.** Commands are argument lists.
- **latexmk runs with `-norc`,** because a project's `.latexmkrc` is executable Perl.
- **Shell escape is off.** Each person approves it per project, on their own machine.
- **The server's LaTeX worker** has no internet access and no app secrets, and has time and memory limits. It never gets the Docker socket, which would effectively give it control of the host.
- **gVisor** is recommended for public instances. The host must have it installed.

## Licensing

Our code is MIT. Two planned components are not:

| Component | Licence | Handling |
|---|---|---|
| Texyon WASM engine | AGPL 3.0 or later, because it includes MuPDF | Optional engine, downloaded separately |
| TexLab | GPL 3.0 | Separate process, downloaded or already installed |

Rules for Texyon:

1. Only `compiler-texyon` refers to it, and no other package imports that one directly.
2. It loads on demand in its own worker and is never in the main bundle.
3. The About page links to the source of the exact version in use. If we patch it, we publish the patches.
4. A build flag leaves it out. CI tests both builds.
5. CI fails if GPL or AGPL code appears anywhere outside the approved engine packages.

This structure is not legal advice. Whether shipping Texyon with the app puts the combination under the AGPL needs a lawyer's answer before a commercial launch or before bundling it in the desktop installer.

## Build order

1. **Core:** shadcn workspace, project format, compiler API, typst.ts and Texyon in a simple web editor.
2. **Collaboration:** Monaco binding, accounts, sync and the two-container install.
3. **Desktop:** local projects, local toolchains and sharing to a server.
4. **Server LaTeX:** the sandboxed worker. Until then, web users cannot get exact pdfLaTeX or LuaLaTeX builds.
5. **Later:** comments, version history, two-way folder sync.

## Open risks

Prototype these first, because the results could change the plan:

1. **Texyon on a long, real document.** Measure speed and memory. It was first published in November 2026, and its README warns of large code changes. Pin the version.
2. **IME input during remote edits.** If a remote edit interrupts Chinese or Japanese composition in Monaco, the binding must hold remote edits until composition ends.
3. **Isolating LaTeX jobs without gVisor** on an ordinary self-hosted server.

Also watch:

- **`modern-monaco` in Vite and Electron.** Confirm both at the start of step 1. If bundling fails, serve its files unbundled.
- **Texyon and bibliographies.** LibrePaper, which already integrates Texyon, runs Biber and MakeIndex separately. We need a plan for both in the browser.
- **Typst versions.** Stable typst.ts 0.7.0 contains Typst 0.14.2, while Typst itself is at 0.15.1. A 0.8.0 release candidate contains 0.15.1.

## References

- [shadcn/ui preset](https://ui.shadcn.com/create?preset=b27GcrRo)
- [Texyon](https://github.com/texyon-org/texyon) and [its licence notices](https://github.com/texyon-org/texyon/blob/HEAD/THIRD_PARTY_NOTICES.md)
- [LibrePaper's Texyon integration](https://github.com/LibrePaper/librepaper/pull/157)
- [typst.ts](https://github.com/Myriad-Dreamin/typst.ts), [Tinymist](https://github.com/Myriad-Dreamin/tinymist)
- [modern-monaco](https://github.com/esm-dev/modern-monaco), its [offline](https://github.com/esm-dev/modern-monaco/issues/55) and [bundler](https://github.com/esm-dev/modern-monaco/issues/33) issues
- [Monaco](https://github.com/microsoft/monaco-editor), [y-monaco](https://github.com/yjs/y-monaco)
- [Yjs](https://github.com/yjs/yjs), [Hocuspocus](https://github.com/ueberdosis/hocuspocus)
- [Tauri releases](https://github.com/tauri-apps/tauri/releases)
